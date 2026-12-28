package cinema

import (
	"crypto/sha1"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

var allowedVideoExts = map[string]bool{
	".mp4": true, ".mkv": true, ".avi": true, ".rmvb": true,
	".mov": true, ".m4v": true, ".wmv": true, ".ts": true,
	".webm": true, ".flv": true, ".mpg": true, ".mpeg": true,
}

var (
	reSeasonEpisode = regexp.MustCompile(`(?i)S(\d{1,2})[\s._-]*E(\d{1,3})`)
	reEpisodeOnly   = regexp.MustCompile(`(?i)(?:EP?|第)\s*(\d{1,3})\s*(?:集|话)?`)
	reLeadingNum    = regexp.MustCompile(`^0*(\d{1,3})(?:[^\d]|$)`)
	reSeasonDir     = regexp.MustCompile(`(?i)season[\s._-]*(\d{1,2})|第\s*(\d{1,2})\s*季`)
	reParenYear     = regexp.MustCompile(`[\(（\[\s.](19\d{2}|20\d{2})[\)）\]\s.]?`)
	reBracketPrefix = regexp.MustCompile(`^(\[[^\]]+\]|【[^】]+】)\s*`)
	reCDPart        = regexp.MustCompile(`(?i)[.\s_-]*(?:cd|disc|part)\s*(\d+)$`)
	reQualityTail   = regexp.MustCompile(`(?i)[.\s_-]*(?:1080p|720p|1024p|2160p|4k|bluray|bdrip|dvdrip|webrip|web-dl|x264|x265|hevc|aac|dts|remux|extended|hdtv).*$`)
)

type jfMeta struct {
	ID            string
	Type          string
	Name          string
	OriginalTitle string
	Year          int
	Rating        float64
	Genres        []string
	Tagline       string
	Overview      string
	Path          string
	DurationSec   int
	Width         int
	Height        int
	Size          int64
	SeasonNum     int
	EpisodeNum    int
	SeriesID      string
	VideoCodec    string
	AudioCodec    string
	PosterSrc     string
	BackdropSrc   string
	LogoSrc       string
	ThumbSrc      string
	Directors     []string
	Actors        []Actor
	Watched       bool
	PlayCount     int
	PositionSec   float64
	IsFavorite    bool
	LastPlayedAt  int64
}

func normPathKey(p string) string {
	if p == "" {
		return ""
	}
	return strings.ToLower(filepath.Clean(p))
}

// loadJellyfinSnapshot 以只读方式读取本地 Jellyfin SQLite 数据库，无需 Jellyfin 服务启动。
func loadJellyfinSnapshot(dbPath string) (map[string]*jfMeta, error) {
	byPath := map[string]*jfMeta{}
	if strings.TrimSpace(dbPath) == "" {
		return byPath, nil
	}
	if _, err := os.Stat(dbPath); err != nil {
		return byPath, nil
	}

	dsn := "file:" + filepath.ToSlash(dbPath) + "?mode=ro&_pragma=busy_timeout(2000)"
	jdb, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	defer jdb.Close()

	byID := map[string]*jfMeta{}
	rows, err := jdb.Query(`
		SELECT Id, Type, COALESCE(Name,''), COALESCE(OriginalTitle,''),
		       COALESCE(ProductionYear,0), COALESCE(CommunityRating,0),
		       COALESCE(Genres,''), COALESCE(Tagline,''), COALESCE(Overview,''),
		       COALESCE(Path,''), COALESCE(RunTimeTicks,0),
		       COALESCE(Width,0), COALESCE(Height,0), COALESCE(Size,0),
		       COALESCE(ParentIndexNumber,0), COALESCE(IndexNumber,0), COALESCE(SeriesId,'')
		FROM BaseItems
		WHERE Type IN (
			'MediaBrowser.Controller.Entities.Movies.Movie',
			'MediaBrowser.Controller.Entities.TV.Series',
			'MediaBrowser.Controller.Entities.TV.Episode'
		)
	`)
	if err != nil {
		return nil, fmt.Errorf("读取 Jellyfin BaseItems 失败: %w", err)
	}
	for rows.Next() {
		var m jfMeta
		var genresStr string
		var ticks int64
		if err := rows.Scan(
			&m.ID, &m.Type, &m.Name, &m.OriginalTitle, &m.Year, &m.Rating,
			&genresStr, &m.Tagline, &m.Overview, &m.Path, &ticks,
			&m.Width, &m.Height, &m.Size, &m.SeasonNum, &m.EpisodeNum, &m.SeriesID,
		); err != nil {
			continue
		}
		if ticks > 0 {
			m.DurationSec = int(ticks / 10_000_000)
		}
		if genresStr != "" {
			for _, g := range strings.Split(genresStr, "|") {
				g = strings.TrimSpace(g)
				if g != "" {
					m.Genres = append(m.Genres, g)
				}
			}
		}
		cp := m
		byID[m.ID] = &cp
		if m.Path != "" {
			byPath[normPathKey(m.Path)] = &cp
		}
	}
	rows.Close()

	// 2. 图片（0=Primary/Poster, 2=Backdrop, 4=Logo, 5=Thumb/Landscape）
	if imgRows, err := jdb.Query(`
		SELECT ItemId, ImageType, COALESCE(Path,'')
		FROM BaseItemImageInfos
		WHERE ImageType IN (0, 2, 4, 5)
	`); err == nil {
		for imgRows.Next() {
			var itemID, imgPath string
			var imgType int
			if imgRows.Scan(&itemID, &imgType, &imgPath) != nil {
				continue
			}
			m := byID[itemID]
			if m == nil || imgPath == "" {
				continue
			}
			switch imgType {
			case 0:
				if m.PosterSrc == "" {
					m.PosterSrc = imgPath
				}
			case 2:
				if m.BackdropSrc == "" {
					m.BackdropSrc = imgPath
				}
			case 4:
				if m.LogoSrc == "" {
					m.LogoSrc = imgPath
				}
			case 5:
				if m.ThumbSrc == "" {
					m.ThumbSrc = imgPath
				}
			}
		}
		imgRows.Close()
	}

	// 3. 编码流信息（StreamType: 0=Audio, 1=Video）
	if stRows, err := jdb.Query(`
		SELECT ItemId, StreamType, COALESCE(Codec,'')
		FROM MediaStreamInfos
		WHERE StreamType IN (0, 1)
		ORDER BY StreamIndex ASC
	`); err == nil {
		for stRows.Next() {
			var itemID, codec string
			var stType int
			if stRows.Scan(&itemID, &stType, &codec) != nil {
				continue
			}
			m := byID[itemID]
			if m == nil || codec == "" {
				continue
			}
			if stType == 1 && m.VideoCodec == "" {
				m.VideoCodec = codec
			} else if stType == 0 && m.AudioCodec == "" {
				m.AudioCodec = codec
			}
		}
		stRows.Close()
	}

	// 4. 导演与主演
	if pRows, err := jdb.Query(`
		SELECT m.ItemId, COALESCE(p.Name,''), COALESCE(m.Role,''), COALESCE(p.PersonType,'')
		FROM PeopleBaseItemMap m
		JOIN Peoples p ON m.PeopleId = p.Id
		ORDER BY COALESCE(m.ListOrder, m.SortOrder, 9999) ASC
	`); err == nil {
		for pRows.Next() {
			var itemID, name, role, ptype string
			if pRows.Scan(&itemID, &name, &role, &ptype) != nil {
				continue
			}
			m := byID[itemID]
			if m == nil || name == "" {
				continue
			}
			if strings.EqualFold(ptype, "Director") {
				if len(m.Directors) < 5 {
					m.Directors = append(m.Directors, name)
				}
			} else if strings.EqualFold(ptype, "Actor") {
				if len(m.Actors) < 10 {
					m.Actors = append(m.Actors, Actor{Name: name, Role: role})
				}
			}
		}
		pRows.Close()
	}

	// 5. 观看记录与收藏
	if uRows, err := jdb.Query(`
		SELECT ItemId, COALESCE(Played,0), COALESCE(PlayCount,0),
		       COALESCE(PlaybackPositionTicks,0), COALESCE(IsFavorite,0), COALESCE(LastPlayedDate,'')
		FROM UserData
	`); err == nil {
		for uRows.Next() {
			var itemID, lastStr string
			var played, playCount, fav int
			var posTicks int64
			if uRows.Scan(&itemID, &played, &playCount, &posTicks, &fav, &lastStr) != nil {
				continue
			}
			m := byID[itemID]
			if m == nil {
				continue
			}
			if played != 0 {
				m.Watched = true
			}
			if playCount > m.PlayCount {
				m.PlayCount = playCount
			}
			if posTicks > 0 && float64(posTicks)/10_000_000.0 > m.PositionSec {
				m.PositionSec = float64(posTicks) / 10_000_000.0
			}
			if fav != 0 {
				m.IsFavorite = true
			}
			if lastStr != "" {
				for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05.9999999", "2006-01-02 15:04:05"} {
					if t, err := time.Parse(layout, lastStr); err == nil {
						if ms := t.UnixMilli(); ms > m.LastPlayedAt {
							m.LastPlayedAt = ms
						}
						break
					}
				}
			}
		}
		uRows.Close()
	}

	return byPath, nil
}

// copyArtToLocal 将 Jellyfin 缓存的海报/背景图复制到 storage/cinema/art/，彻底脱离 Jellyfin 依赖。
func (s *service) copyArtToLocal(srcPath, kindPrefix string) (string, bool) {
	if strings.TrimSpace(srcPath) == "" {
		return "", false
	}
	st, err := os.Stat(srcPath)
	if err != nil || st.IsDir() || st.Size() == 0 {
		return "", false
	}
	ext := strings.ToLower(filepath.Ext(srcPath))
	if ext == "" {
		ext = ".jpg"
	}
	sum := sha1.Sum([]byte(strings.ToLower(filepath.Clean(srcPath))))
	fileName := fmt.Sprintf("%s_%s%s", kindPrefix, hex.EncodeToString(sum[:8]), ext)
	dst := filepath.Join(s.artDir, fileName)
	if _, err := os.Stat(dst); err == nil {
		return fileName, false
	}
	in, err := os.Open(srcPath)
	if err != nil {
		return "", false
	}
	defer in.Close()
	out, err := os.Create(dst)
	if err != nil {
		return "", false
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil || closeErr != nil {
		_ = os.Remove(dst)
		return "", false
	}
	return fileName, true
}

func parseFilenameTitleYear(name string) (string, int) {
	base := strings.TrimSuffix(name, filepath.Ext(name))
	base = reBracketPrefix.ReplaceAllString(base, "")
	year := 0
	if m := reParenYear.FindStringSubmatch(base); len(m) >= 2 {
		year, _ = strconv.Atoi(m[1])
		idx := strings.Index(base, m[0])
		if idx > 0 {
			base = base[:idx]
		}
	}
	base = reQualityTail.ReplaceAllString(base, "")
	base = reCDPart.ReplaceAllString(base, "")
	base = strings.NewReplacer(".", " ", "_", " ").Replace(base)
	base = strings.TrimSpace(strings.Trim(base, "()-[]【】· "))
	if base == "" {
		base = strings.TrimSuffix(name, filepath.Ext(name))
	}
	return base, year
}

func parseSeasonAndEpisode(relPath, fileName string) (int, int) {
	season := 1
	episode := 0
	if m := reSeasonDir.FindStringSubmatch(relPath); len(m) >= 3 {
		if m[1] != "" {
			season, _ = strconv.Atoi(m[1])
		} else if m[2] != "" {
			season, _ = strconv.Atoi(m[2])
		}
	}
	base := strings.TrimSuffix(fileName, filepath.Ext(fileName))
	if m := reSeasonEpisode.FindStringSubmatch(base); len(m) >= 3 {
		season, _ = strconv.Atoi(m[1])
		episode, _ = strconv.Atoi(m[2])
		return season, episode
	}
	if m := reEpisodeOnly.FindStringSubmatch(base); len(m) >= 2 {
		episode, _ = strconv.Atoi(m[1])
		return season, episode
	}
	if m := reLeadingNum.FindStringSubmatch(strings.TrimSpace(base)); len(m) >= 2 {
		episode, _ = strconv.Atoi(m[1])
		return season, episode
	}
	return season, episode
}

type probeInfo struct {
	DurationSec int
	Width       int
	Height      int
	VideoCodec  string
	AudioCodec  string
}

func probeVideoFile(ffprobeExe, filePath string) probeInfo {
	var out probeInfo
	if ffprobeExe == "" {
		return out
	}
	cmd := exec.Command(ffprobeExe,
		"-v", "quiet",
		"-print_format", "json",
		"-show_format",
		"-show_streams",
		filePath,
	)
	raw, err := cmd.Output()
	if err != nil {
		return out
	}
	var parsed struct {
		Format struct {
			Duration string `json:"duration"`
		} `json:"format"`
		Streams []struct {
			CodecType string `json:"codec_type"`
			CodecName string `json:"codec_name"`
			Width     int    `json:"width"`
			Height    int    `json:"height"`
		} `json:"streams"`
	}
	if json.Unmarshal(raw, &parsed) != nil {
		return out
	}
	if d, err := strconv.ParseFloat(parsed.Format.Duration, 64); err == nil && d > 0 {
		out.DurationSec = int(d)
	}
	for _, st := range parsed.Streams {
		if st.CodecType == "video" && out.VideoCodec == "" {
			out.VideoCodec = st.CodecName
			out.Width = st.Width
			out.Height = st.Height
		} else if st.CodecType == "audio" && out.AudioCodec == "" {
			out.AudioCodec = st.CodecName
		}
	}
	return out
}

// extractFrameThumb 当没有 Jellyfin 海报时，使用 ffmpeg 抽取视频画面作为默认封面。
func (s *service) extractFrameThumb(ffmpegExe, videoPath, kindPrefix string) (string, bool) {
	if ffmpegExe == "" {
		return "", false
	}
	sum := sha1.Sum([]byte("frame:" + strings.ToLower(filepath.Clean(videoPath))))
	fileName := fmt.Sprintf("%s_%s.jpg", kindPrefix, hex.EncodeToString(sum[:8]))
	dst := filepath.Join(s.artDir, fileName)
	if _, err := os.Stat(dst); err == nil {
		return fileName, false
	}
	cmd := exec.Command(ffmpegExe,
		"-y", "-ss", "00:02:00", "-i", videoPath,
		"-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4", dst,
	)
	if err := cmd.Run(); err != nil {
		// 短视频可能不足 2 分钟，回退到第 5 秒
		cmd2 := exec.Command(ffmpegExe,
			"-y", "-ss", "00:00:05", "-i", videoPath,
			"-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "4", dst,
		)
		if err2 := cmd2.Run(); err2 != nil {
			return "", false
		}
	}
	if st, err := os.Stat(dst); err == nil && st.Size() > 0 {
		return fileName, true
	}
	return "", false
}

func (s *service) scanAll() (*ScanResult, error) {
	s.scanMu.Lock()
	defer s.scanMu.Unlock()

	started := time.Now()
	cfg := s.loadSettings()
	res := &ScanResult{}

	jfMap, err := loadJellyfinSnapshot(cfg.JellyfinDBPath)
	if err != nil {
		res.Warnings = append(res.Warnings, "Jellyfin 数据库读取警告: "+err.Error())
		jfMap = map[string]*jfMeta{}
	}
	res.JellyfinLoaded = len(jfMap)

	ffExe := detectExecutable(cfg.FfmpegPath, s.defaultFF)
	fpExe := detectExecutable(cfg.FfprobePath, s.defaultFP)
	now := time.Now().UnixMilli()

	// 加载当前 cinema_items 用于保留用户本地观看状态与手动编辑
	existingItems := map[string]Item{}
	if rows, err := s.db.Query(`SELECT ` + itemCols + ` FROM cinema_items`); err == nil {
		for rows.Next() {
			if it, err := scanItem(rows); err == nil {
				existingItems[normPathKey(it.FilePath)] = it
			}
		}
		rows.Close()
	}

	seenItemPaths := map[string]bool{}

	// ========== 1. 扫描电影目录 ==========
	for _, rootDir := range cfg.MovieDirs {
		if st, err := os.Stat(rootDir); err != nil || !st.IsDir() {
			res.Warnings = append(res.Warnings, "电影目录不可访问: "+rootDir)
			continue
		}
		var videoFiles []string
		_ = filepath.WalkDir(rootDir, func(path string, d os.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			if allowedVideoExts[strings.ToLower(filepath.Ext(d.Name()))] {
				videoFiles = append(videoFiles, path)
			}
			return nil
		})
		sort.Strings(videoFiles)

		for _, fp := range videoFiles {
			info, err := os.Stat(fp)
			if err != nil {
				continue
			}
			key := normPathKey(fp)
			seenItemPaths[key] = true

			jf := jfMap[key]
			ex, hasEx := existingItems[key]

			title, year := parseFilenameTitleYear(filepath.Base(fp))
			var origTitle, tagline, overview, jfID, vCodec, aCodec string
			var rating float64
			var genres, directors []string
			var actors []Actor
			var durSec, width, height int
			var posterName, backdropName, logoName string
			watched := false
			playCount := 0
			posSec := 0.0
			fav := false
			lastPlayed := int64(0)

			if jf != nil {
				jfID = jf.ID
				if jf.Name != "" {
					title = jf.Name
				}
				origTitle = jf.OriginalTitle
				if jf.Year > 0 {
					year = jf.Year
				}
				rating = jf.Rating
				genres = jf.Genres
				tagline = jf.Tagline
				overview = jf.Overview
				directors = jf.Directors
				actors = jf.Actors
				durSec = jf.DurationSec
				width = jf.Width
				height = jf.Height
				vCodec = jf.VideoCodec
				aCodec = jf.AudioCodec
				watched = jf.Watched
				playCount = jf.PlayCount
				posSec = jf.PositionSec
				fav = jf.IsFavorite
				lastPlayed = jf.LastPlayedAt

				if fn, copied := s.copyArtToLocal(jf.PosterSrc, "poster"); fn != "" {
					posterName = fn
					if copied {
						res.ArtworkCopied++
					}
				}
				if fn, copied := s.copyArtToLocal(jf.BackdropSrc, "backdrop"); fn != "" {
					backdropName = fn
					if copied {
						res.ArtworkCopied++
					}
				}
				if fn, copied := s.copyArtToLocal(jf.LogoSrc, "logo"); fn != "" {
					logoName = fn
					if copied {
						res.ArtworkCopied++
					}
				}
			}

			// CD2 若无独立 Jellyfin 元数据，则尝试复用同目录 CD1 的元数据并标明 CD2
			if jf == nil {
				baseNoExt := strings.TrimSuffix(filepath.Base(fp), filepath.Ext(fp))
				if m := reCDPart.FindStringSubmatch(baseNoExt); len(m) >= 2 && m[1] != "1" {
					title = fmt.Sprintf("%s (CD%s)", title, m[1])
					cd1Path := reCDPart.ReplaceAllString(baseNoExt, ".CD1") + filepath.Ext(fp)
					if cd1JF := jfMap[normPathKey(filepath.Join(filepath.Dir(fp), cd1Path))]; cd1JF != nil {
						if cd1JF.Name != "" {
							title = fmt.Sprintf("%s (CD%s)", cd1JF.Name, m[1])
						}
						origTitle = cd1JF.OriginalTitle
						year = cd1JF.Year
						rating = cd1JF.Rating
						genres = cd1JF.Genres
						overview = cd1JF.Overview
						directors = cd1JF.Directors
						actors = cd1JF.Actors
						if fn, copied := s.copyArtToLocal(cd1JF.PosterSrc, "poster"); fn != "" {
							posterName = fn
							if copied {
								res.ArtworkCopied++
							}
						}
						if fn, copied := s.copyArtToLocal(cd1JF.BackdropSrc, "backdrop"); fn != "" {
							backdropName = fn
							if copied {
								res.ArtworkCopied++
							}
						}
					}
				}
			}

			// 若缺少时长/分辨率且有 ffprobe，则补探一次（已存在记录直接复用以免重复探测）
			if hasEx && durSec == 0 {
				durSec = ex.DurationSec
				width = ex.Width
				height = ex.Height
				vCodec = firstNonEmpty(vCodec, ex.VideoCodec)
				aCodec = firstNonEmpty(aCodec, ex.AudioCodec)
			}
			if durSec == 0 && fpExe != "" {
				pi := probeVideoFile(fpExe, fp)
				durSec, width, height = pi.DurationSec, pi.Width, pi.Height
				vCodec, aCodec = pi.VideoCodec, pi.AudioCodec
			}
			if posterName == "" && hasEx {
				posterName = ex.PosterPath
			}
			if posterName == "" && ffExe != "" {
				if fn, copied := s.extractFrameThumb(ffExe, fp, "frame"); fn != "" {
					posterName = fn
					if copied {
						res.ArtworkCopied++
					}
				}
			}

			// 保留本地已迁移/已编辑的元数据与较新观看进度（确保卸载 Jellyfin 后再次扫描绝不丢失海报与简介）
			if hasEx {
				if jf == nil && ex.Title != "" {
					title = ex.Title
				}
				jfID = firstNonEmpty(jfID, ex.JellyfinID)
				origTitle = firstNonEmpty(origTitle, ex.OriginalTitle)
				if year == 0 {
					year = ex.Year
				}
				if rating == 0 {
					rating = ex.Rating
				}
				if len(genres) == 0 && len(ex.Genres) > 0 {
					genres = ex.Genres
				}
				tagline = firstNonEmpty(tagline, ex.Tagline)
				overview = firstNonEmpty(overview, ex.Overview)
				if len(directors) == 0 && len(ex.Directors) > 0 {
					directors = ex.Directors
				}
				if len(actors) == 0 && len(ex.Actors) > 0 {
					actors = ex.Actors
				}
				posterName = firstNonEmpty(posterName, ex.PosterPath)
				backdropName = firstNonEmpty(backdropName, ex.BackdropPath)
				logoName = firstNonEmpty(logoName, ex.LogoPath)
				if ex.LastPlayedAt >= lastPlayed {
					watched = ex.Watched
					posSec = ex.PositionSec
					lastPlayed = ex.LastPlayedAt
				}
				if ex.PlayCount > playCount {
					playCount = ex.PlayCount
				}
				if ex.IsFavorite {
					fav = true
				}
			}

			if genres == nil {
				genres = []string{}
			}
			if directors == nil {
				directors = []string{}
			}
			if actors == nil {
				actors = []Actor{}
			}
			genresJSON, _ := json.Marshal(genres)
			dirsJSON, _ := json.Marshal(directors)
			actorsJSON, _ := json.Marshal(actors)
			dateAdded := info.ModTime().UnixMilli()
			if hasEx && ex.DateAdded > 0 {
				dateAdded = ex.DateAdded
			}

			_, err = s.db.Exec(`
				INSERT INTO cinema_items (
					kind, jellyfin_id, title, original_title, year, rating, genres, tagline, overview,
					directors, actors, poster_path, backdrop_path, logo_path, file_path, file_size,
					duration_sec, width, height, video_codec, audio_codec,
					watched, play_count, position_sec, is_favorite, last_played_at, date_added, updated_at
				) VALUES ('movie',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
				ON CONFLICT(file_path) DO UPDATE SET
					jellyfin_id=excluded.jellyfin_id, title=excluded.title, original_title=excluded.original_title,
					year=excluded.year, rating=excluded.rating, genres=excluded.genres,
					tagline=excluded.tagline, overview=excluded.overview, directors=excluded.directors,
					actors=excluded.actors, poster_path=excluded.poster_path, backdrop_path=excluded.backdrop_path,
					logo_path=excluded.logo_path, file_size=excluded.file_size, duration_sec=excluded.duration_sec,
					width=excluded.width, height=excluded.height, video_codec=excluded.video_codec,
					audio_codec=excluded.audio_codec, watched=excluded.watched, play_count=excluded.play_count,
					position_sec=excluded.position_sec, is_favorite=excluded.is_favorite,
					last_played_at=excluded.last_played_at, updated_at=excluded.updated_at
			`,
				jfID, title, origTitle, year, rating, string(genresJSON), tagline, overview,
				string(dirsJSON), string(actorsJSON), posterName, backdropName, logoName,
				fp, info.Size(), durSec, width, height, vCodec, aCodec,
				boolToInt(watched), playCount, posSec, boolToInt(fav), lastPlayed, dateAdded, now,
			)
			if err == nil {
				res.MoviesTotal++
			}
		}
	}

	// ========== 2. 扫描电视剧目录（每个一级子文件夹 = 一部剧集） ==========
	for _, rootDir := range cfg.TVDirs {
		entries, err := os.ReadDir(rootDir)
		if err != nil {
			res.Warnings = append(res.Warnings, "剧集目录不可访问: "+rootDir)
			continue
		}
		for _, ent := range entries {
			if !ent.IsDir() {
				continue
			}
			seriesDir := filepath.Join(rootDir, ent.Name())
			var epFiles []string
			_ = filepath.WalkDir(seriesDir, func(path string, d os.DirEntry, err error) error {
				if err != nil || d.IsDir() {
					return nil
				}
				if allowedVideoExts[strings.ToLower(filepath.Ext(d.Name()))] {
					epFiles = append(epFiles, path)
				}
				return nil
			})
			if len(epFiles) == 0 {
				continue
			}
			sort.Strings(epFiles)

			sKey := normPathKey(seriesDir)
			seenItemPaths[sKey] = true

			jf := jfMap[sKey]
			ex, hasEx := existingItems[sKey]

			// 中文文件夹名优先作为主片名（Jellyfin 常把中文字幕剧刮成英文名）
			folderName := strings.TrimSpace(ent.Name())
			title := folderName
			origTitle := ""
			year := 0
			rating := 0.0
			var genres, directors []string
			var actors []Actor
			var tagline, overview, jfID, posterName, backdropName, logoName string
			fav := false
			lastPlayed := int64(0)

			if jf != nil {
				jfID = jf.ID
				if jf.Name != "" && !strings.EqualFold(jf.Name, folderName) {
					// 如果 Jellyfin 名本身含中文则优先用 Jellyfin 名，否则保留中文目录名并把英文名放副标题
					if containsCJK(jf.Name) {
						title = jf.Name
						origTitle = jf.OriginalTitle
					} else {
						title = folderName
						origTitle = jf.Name
					}
				}
				year = jf.Year
				rating = jf.Rating
				genres = jf.Genres
				tagline = jf.Tagline
				overview = jf.Overview
				directors = jf.Directors
				actors = jf.Actors
				fav = jf.IsFavorite
				lastPlayed = jf.LastPlayedAt
				if fn, copied := s.copyArtToLocal(jf.PosterSrc, "poster"); fn != "" {
					posterName = fn
					if copied {
						res.ArtworkCopied++
					}
				}
				if fn, copied := s.copyArtToLocal(jf.BackdropSrc, "backdrop"); fn != "" {
					backdropName = fn
					if copied {
						res.ArtworkCopied++
					}
				}
				if fn, copied := s.copyArtToLocal(jf.LogoSrc, "logo"); fn != "" {
					logoName = fn
					if copied {
						res.ArtworkCopied++
					}
				}
			}

			// 兼容被 Jellyfin 误识别为 Movie 的剧集目录（如京城怪物、铁拳教育）：借用首集元数据
			if jf == nil && len(epFiles) > 0 {
				if firstJF := jfMap[normPathKey(epFiles[0])]; firstJF != nil {
					if year == 0 {
						year = firstJF.Year
					}
					if rating == 0 {
						rating = firstJF.Rating
					}
					if len(genres) == 0 {
						genres = firstJF.Genres
					}
					if overview == "" {
						overview = firstJF.Overview
					}
					if fn, copied := s.copyArtToLocal(firstJF.PosterSrc, "poster"); fn != "" && posterName == "" {
						posterName = fn
						if copied {
							res.ArtworkCopied++
						}
					}
					if fn, copied := s.copyArtToLocal(firstJF.BackdropSrc, "backdrop"); fn != "" && backdropName == "" {
						backdropName = fn
						if copied {
							res.ArtworkCopied++
						}
					}
				}
			}

			// 从子文件夹名（如 Season1(2024)）补提取年份
			if year == 0 {
				for _, epf := range epFiles {
					if _, y := parseFilenameTitleYear(epf); y > 0 {
						year = y
						break
					}
				}
			}
			if posterName == "" && hasEx {
				posterName = ex.PosterPath
			}
			if posterName == "" && ffExe != "" && len(epFiles) > 0 {
				if fn, copied := s.extractFrameThumb(ffExe, epFiles[0], "frame"); fn != "" {
					posterName = fn
					if copied {
						res.ArtworkCopied++
					}
				}
			}
			if hasEx {
				if jf == nil && ex.Title != "" {
					title = ex.Title
				}
				jfID = firstNonEmpty(jfID, ex.JellyfinID)
				origTitle = firstNonEmpty(origTitle, ex.OriginalTitle)
				if year == 0 {
					year = ex.Year
				}
				if rating == 0 {
					rating = ex.Rating
				}
				if len(genres) == 0 && len(ex.Genres) > 0 {
					genres = ex.Genres
				}
				tagline = firstNonEmpty(tagline, ex.Tagline)
				overview = firstNonEmpty(overview, ex.Overview)
				if len(directors) == 0 && len(ex.Directors) > 0 {
					directors = ex.Directors
				}
				if len(actors) == 0 && len(ex.Actors) > 0 {
					actors = ex.Actors
				}
				posterName = firstNonEmpty(posterName, ex.PosterPath)
				backdropName = firstNonEmpty(backdropName, ex.BackdropPath)
				logoName = firstNonEmpty(logoName, ex.LogoPath)
				if ex.IsFavorite {
					fav = true
				}
				if ex.LastPlayedAt > lastPlayed {
					lastPlayed = ex.LastPlayedAt
				}
			}

			if genres == nil {
				genres = []string{}
			}
			if directors == nil {
				directors = []string{}
			}
			if actors == nil {
				actors = []Actor{}
			}
			genresJSON, _ := json.Marshal(genres)
			dirsJSON, _ := json.Marshal(directors)
			actorsJSON, _ := json.Marshal(actors)
			dirInfo, _ := os.Stat(seriesDir)
			dateAdded := now
			if dirInfo != nil {
				dateAdded = dirInfo.ModTime().UnixMilli()
			}
			if hasEx && ex.DateAdded > 0 {
				dateAdded = ex.DateAdded
			}

			var totalSize int64
			var maxW, maxH int
			for _, epf := range epFiles {
				if fi, err := os.Stat(epf); err == nil {
					totalSize += fi.Size()
				}
				if ej := jfMap[normPathKey(epf)]; ej != nil && ej.Width > maxW {
					maxW, maxH = ej.Width, ej.Height
				}
			}
			if maxW == 0 && hasEx {
				maxW, maxH = ex.Width, ex.Height
			}

			_, err = s.db.Exec(`
				INSERT INTO cinema_items (
					kind, jellyfin_id, title, original_title, year, rating, genres, tagline, overview,
					directors, actors, poster_path, backdrop_path, logo_path, file_path, file_size,
					duration_sec, width, height, video_codec, audio_codec,
					watched, play_count, position_sec, is_favorite, last_played_at, date_added, updated_at
				) VALUES ('series',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,'','',0,0,0,?,?,?,?)
				ON CONFLICT(file_path) DO UPDATE SET
					jellyfin_id=excluded.jellyfin_id, title=excluded.title, original_title=excluded.original_title,
					year=excluded.year, rating=excluded.rating, genres=excluded.genres,
					tagline=excluded.tagline, overview=excluded.overview, directors=excluded.directors,
					actors=excluded.actors, poster_path=excluded.poster_path, backdrop_path=excluded.backdrop_path,
					logo_path=excluded.logo_path, file_size=excluded.file_size,
					width=excluded.width, height=excluded.height, is_favorite=excluded.is_favorite,
					last_played_at=excluded.last_played_at, updated_at=excluded.updated_at
			`,
				jfID, title, origTitle, year, rating, string(genresJSON), tagline, overview,
				string(dirsJSON), string(actorsJSON), posterName, backdropName, logoName,
				seriesDir, totalSize, maxW, maxH, boolToInt(fav), lastPlayed, dateAdded, now,
			)
			if err != nil {
				continue
			}

			var seriesItemID int64
			_ = s.db.QueryRow(`SELECT id FROM cinema_items WHERE file_path = ?`, seriesDir).Scan(&seriesItemID)
			if seriesItemID <= 0 {
				continue
			}
			res.SeriesTotal++

			// 加载该剧集已有的单集记录以保留本地进度
			existingEps := map[string]Episode{}
			for _, ep := range s.loadEpisodes(seriesItemID) {
				existingEps[normPathKey(ep.FilePath)] = ep
			}
			seenEpPaths := map[string]bool{}

			for idx, epf := range epFiles {
				fi, err := os.Stat(epf)
				if err != nil {
					continue
				}
				epKey := normPathKey(epf)
				seenEpPaths[epKey] = true
				rel, _ := filepath.Rel(seriesDir, epf)
				seasonNum, epNum := parseSeasonAndEpisode(rel, filepath.Base(epf))
				if epNum <= 0 {
					epNum = idx + 1
				}

				ej := jfMap[epKey]
				eex, hasEex := existingEps[epKey]

				epTitle := fmt.Sprintf("第 %d 集", epNum)
				var epJFID, epOverview, epThumb, evc, eac string
				var eDur, ew, eh int
				eWatched := false
				ePos := 0.0
				eLast := int64(0)

				if ej != nil && ej.Type == "MediaBrowser.Controller.Entities.TV.Episode" {
					epJFID = ej.ID
					if ej.SeasonNum > 0 {
						seasonNum = ej.SeasonNum
					}
					if ej.EpisodeNum > 0 {
						epNum = ej.EpisodeNum
					}
					if ej.Name != "" {
						epTitle = ej.Name
					}
					epOverview = ej.Overview
					eDur, ew, eh = ej.DurationSec, ej.Width, ej.Height
					evc, eac = ej.VideoCodec, ej.AudioCodec
					eWatched, ePos, eLast = ej.Watched, ej.PositionSec, ej.LastPlayedAt
					if fn, copied := s.copyArtToLocal(firstNonEmpty(ej.PosterSrc, ej.ThumbSrc), "thumb"); fn != "" {
						epThumb = fn
						if copied {
							res.ArtworkCopied++
						}
					}
				} else if ej != nil {
					eDur, ew, eh = ej.DurationSec, ej.Width, ej.Height
					evc, eac = ej.VideoCodec, ej.AudioCodec
				}

				if hasEex {
					epJFID = firstNonEmpty(epJFID, eex.JellyfinID)
					if ej == nil && eex.Title != "" {
						epTitle = eex.Title
					}
					epOverview = firstNonEmpty(epOverview, eex.Overview)
					epThumb = firstNonEmpty(epThumb, eex.ThumbPath)
					if eDur == 0 {
						eDur, ew, eh = eex.DurationSec, eex.Width, eex.Height
						evc = firstNonEmpty(evc, eex.VideoCodec)
						eac = firstNonEmpty(eac, eex.AudioCodec)
					}
					if eex.LastPlayedAt >= eLast {
						eWatched = eex.Watched
						ePos = eex.PositionSec
						eLast = eex.LastPlayedAt
					}
				}
				if eDur == 0 && fpExe != "" {
					pi := probeVideoFile(fpExe, epf)
					eDur, ew, eh = pi.DurationSec, pi.Width, pi.Height
					evc, eac = pi.VideoCodec, pi.AudioCodec
				}

				_, err = s.db.Exec(`
					INSERT INTO cinema_episodes (
						item_id, jellyfin_id, season_num, episode_num, title, overview, thumb_path,
						file_path, file_size, duration_sec, width, height, video_codec, audio_codec,
						watched, position_sec, last_played_at
					) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
					ON CONFLICT(file_path) DO UPDATE SET
						item_id=excluded.item_id, jellyfin_id=excluded.jellyfin_id,
						season_num=excluded.season_num, episode_num=excluded.episode_num,
						title=excluded.title, overview=excluded.overview, thumb_path=excluded.thumb_path,
						file_size=excluded.file_size, duration_sec=excluded.duration_sec,
						width=excluded.width, height=excluded.height,
						video_codec=excluded.video_codec, audio_codec=excluded.audio_codec,
						watched=excluded.watched, position_sec=excluded.position_sec,
						last_played_at=excluded.last_played_at
				`,
					seriesItemID, epJFID, seasonNum, epNum, epTitle, epOverview, epThumb,
					epf, fi.Size(), eDur, ew, eh, evc, eac,
					boolToInt(eWatched), ePos, eLast,
				)
				if err == nil {
					res.EpisodesTotal++
				}
			}

			// 清理该剧集下已从磁盘删除的分集
			for epKey, eex := range existingEps {
				if !seenEpPaths[epKey] {
					_, _ = s.db.Exec(`DELETE FROM cinema_episodes WHERE id = ?`, eex.ID)
				}
			}
		}
	}

	// 清理已从磁盘移除的条目（仅当对应根目录仍可访问时清理，防止移动硬盘未插导致误删）
	accessibleRoots := map[string]bool{}
	for _, d := range append(append([]string{}, cfg.MovieDirs...), cfg.TVDirs...) {
		if st, err := os.Stat(d); err == nil && st.IsDir() {
			accessibleRoots[normPathKey(d)] = true
		}
	}
	for key, ex := range existingItems {
		if seenItemPaths[key] {
			continue
		}
		underAccessible := false
		for rootKey := range accessibleRoots {
			if strings.HasPrefix(key, rootKey+string(os.PathSeparator)) || key == rootKey {
				underAccessible = true
				break
			}
		}
		if underAccessible {
			_, _ = s.db.Exec(`DELETE FROM cinema_items WHERE id = ?`, ex.ID)
			res.RemovedMissing++
		}
	}

	s.setConfig("last_scan_at", strconv.FormatInt(now, 10))
	res.DurationMs = time.Since(started).Milliseconds()
	return res, nil
}

func containsCJK(s string) bool {
	for _, r := range s {
		if r >= 0x4e00 && r <= 0x9fff {
			return true
		}
	}
	return false
}
