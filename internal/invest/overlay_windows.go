//go:build windows

package invest

import (
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"

	"homeserver/internal/util"
)

var (
	overlayMu  sync.Mutex
	overlayCmd *exec.Cmd
)

func isOverlayActive() bool {
	overlayMu.Lock()
	defer overlayMu.Unlock()
	return overlayCmd != nil && overlayCmd.Process != nil
}

func stopOverlay() {
	overlayMu.Lock()
	cmd := overlayCmd
	overlayCmd = nil
	overlayMu.Unlock()
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
}

func startOverlay(port string) error {
	overlayMu.Lock()
	if overlayCmd != nil && overlayCmd.Process != nil {
		overlayMu.Unlock()
		return nil
	}
	overlayMu.Unlock()

	if port == "" {
		port = "8080"
	}

	scriptPath := filepath.Join(os.TempDir(), "homeserver_invest_overlay.ps1")
	psScript := buildOverlayPowerShellScript(port)
	// Write UTF-8 with BOM so Windows PowerShell 5.1 parses Chinese characters cleanly
	bom := []byte{0xEF, 0xBB, 0xBF}
	if err := os.WriteFile(scriptPath, append(bom, []byte(psScript)...), 0o644); err != nil {
		return err
	}

	cmd := exec.Command("powershell.exe",
		"-NoProfile",
		"-STA",
		"-WindowStyle", "Hidden",
		"-ExecutionPolicy", "Bypass",
		"-File", scriptPath,
	)
	if err := cmd.Start(); err != nil {
		return err
	}

	overlayMu.Lock()
	overlayCmd = cmd
	overlayMu.Unlock()

	go func(c *exec.Cmd) {
		_ = c.Wait()
		overlayMu.Lock()
		if overlayCmd == c {
			overlayCmd = nil
		}
		overlayMu.Unlock()
	}(cmd)

	return nil
}

func (s *service) handleOverlay(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		util.WriteJSON(w, 200, map[string]any{"active": isOverlayActive(), "supported": true})
	case http.MethodPost:
		var body struct {
			Action string `json:"action"` // show | hide | toggle
		}
		_ = util.DecodeJSON(r, &body)
		act := strings.ToLower(strings.TrimSpace(body.Action))
		if act == "" {
			act = "toggle"
		}
		port := "8080"
		if idx := strings.LastIndex(r.Host, ":"); idx >= 0 && idx+1 < len(r.Host) {
			port = r.Host[idx+1:]
		}
		switch act {
		case "show":
			if err := startOverlay(port); err != nil {
				util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
				return
			}
		case "hide":
			stopOverlay()
		default: // toggle
			if isOverlayActive() {
				stopOverlay()
			} else {
				if err := startOverlay(port); err != nil {
					util.WriteJSON(w, 500, map[string]any{"error": err.Error()})
					return
				}
			}
		}
		util.WriteJSON(w, 200, map[string]any{"active": isOverlayActive(), "supported": true})
	default:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
	}
}

func buildOverlayPowerShellScript(port string) string {
	return fmt.Sprintf(`Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase

$apiUrl = "http://127.0.0.1:%s/api/invest/watchlist"

[xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="实时行情悬浮窗"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        Topmost="True"
        ShowInTaskbar="False"
        ResizeMode="NoResize"
        SizeToContent="WidthAndHeight">
    <Border x:Name="RootBorder" CornerRadius="12" Background="#73111827" BorderBrush="#40FFFFFF" BorderThickness="1" Padding="12,10" MinWidth="280">
        <StackPanel>
            <Grid x:Name="HeaderBar" Margin="0,0,0,6" Cursor="SizeAll">
                <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="Auto"/>
                    <ColumnDefinition Width="Auto"/>
                </Grid.ColumnDefinitions>
                <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
                    <TextBlock Text="📈 实时行情" Foreground="#F9FAFB" FontSize="13" FontWeight="Bold"/>
                    <TextBlock x:Name="TimeLbl" Text="" Foreground="#9CA3AF" FontSize="10" Margin="8,2,0,0" VerticalAlignment="Center"/>
                </StackPanel>
                <Button x:Name="ToggleBtn" Grid.Column="1" Content="隐藏" FontSize="11" Foreground="#D1D5DB" Background="#26FFFFFF" BorderThickness="0" Padding="8,2" Margin="6,0,4,0" Cursor="Hand"/>
                <Button x:Name="CloseBtn" Grid.Column="2" Content="✕" FontSize="11" Foreground="#FCA5A5" Background="#26EF4444" BorderThickness="0" Padding="7,2" Cursor="Hand"/>
            </Grid>
            <StackPanel x:Name="RowsPanel"/>
        </StackPanel>
    </Border>
</Window>
"@

$reader = New-Object System.Xml.XmlNodeReader $xaml
$win = [Windows.Markup.XamlReader]::Load($reader)

$workArea = [System.Windows.SystemParameters]::WorkArea
$win.Left = $workArea.Right - 340
$win.Top = $workArea.Top + 60

$header = $win.FindName("HeaderBar")
$header.Add_MouseLeftButtonDown({ $win.DragMove() })

$rowsPanel = $win.FindName("RowsPanel")
$timeLbl = $win.FindName("TimeLbl")
$toggleBtn = $win.FindName("ToggleBtn")
$closeBtn = $win.FindName("CloseBtn")

$script:collapsed = $false
$toggleBtn.Add_Click({
    $script:collapsed = -not $script:collapsed
    if ($script:collapsed) {
        $rowsPanel.Visibility = [System.Windows.Visibility]::Collapsed
        $toggleBtn.Content = "显示"
    } else {
        $rowsPanel.Visibility = [System.Windows.Visibility]::Visible
        $toggleBtn.Content = "隐藏"
    }
})

$closeBtn.Add_Click({ $win.Close() })

function Update-Quotes {
    try {
        $wc = New-Object System.Net.WebClient
        $wc.Encoding = [System.Text.Encoding]::UTF8
        $json = $wc.DownloadString($apiUrl) | ConvertFrom-Json
        $items = $json.items
        $rowsPanel.Children.Clear()
        if (-not $items -or $items.Count -eq 0) {
            $tb = New-Object System.Windows.Controls.TextBlock
            $tb.Text = "暂无持仓或自选股"
            $tb.Foreground = "#9CA3AF"
            $tb.FontSize = 12
            $tb.Margin = "0,4,0,2"
            $rowsPanel.Children.Add($tb) | Out-Null
        } else {
            foreach ($it in $items) {
                $row = New-Object System.Windows.Controls.Grid
                $row.Margin = "0,3,0,3"
                $c1 = New-Object System.Windows.Controls.ColumnDefinition; $c1.Width = "*"
                $c2 = New-Object System.Windows.Controls.ColumnDefinition; $c2.Width = "Auto"
                $c3 = New-Object System.Windows.Controls.ColumnDefinition; $c3.Width = "Auto"
                $row.ColumnDefinitions.Add($c1)
                $row.ColumnDefinitions.Add($c2)
                $row.ColumnDefinitions.Add($c3)

                $prefix = if ($it.is_holding) { "★ " } else { "" }
                $nameTb = New-Object System.Windows.Controls.TextBlock
                $nameTb.Text = "$prefix$($it.name) ($($it.code))"
                $nameTb.Foreground = "#E5E7EB"
                $nameTb.FontSize = 12
                $nameTb.Margin = "0,0,14,0"
                [System.Windows.Controls.Grid]::SetColumn($nameTb, 0)

                $pct = [double]$it.change_pct
                $color = if ($pct -gt 0) { "#FB7185" } elseif ($pct -lt 0) { "#34D399" } else { "#D1D5DB" }
                $sign = if ($pct -gt 0) { "+" } else { "" }

                $priceTb = New-Object System.Windows.Controls.TextBlock
                $priceTb.Text = ("{0:N3}" -f [double]$it.current_price).TrimEnd('0').TrimEnd('.')
                if ($priceTb.Text -notmatch '\.') { $priceTb.Text += ".00" }
                $priceTb.Foreground = $color
                $priceTb.FontSize = 12
                $priceTb.FontWeight = "SemiBold"
                $priceTb.Margin = "0,0,10,0"
                $priceTb.HorizontalAlignment = "Right"
                [System.Windows.Controls.Grid]::SetColumn($priceTb, 1)

                $pctTb = New-Object System.Windows.Controls.TextBlock
                $pctTb.Text = "$sign$($pct.ToString('0.00'))%%"
                $pctTb.Foreground = $color
                $pctTb.FontSize = 12
                $pctTb.FontWeight = "SemiBold"
                $pctTb.HorizontalAlignment = "Right"
                [System.Windows.Controls.Grid]::SetColumn($pctTb, 2)

                $row.Children.Add($nameTb) | Out-Null
                $row.Children.Add($priceTb) | Out-Null
                $row.Children.Add($pctTb) | Out-Null
                $rowsPanel.Children.Add($row) | Out-Null
            }
        }
        $timeLbl.Text = (Get-Date).ToString("HH:mm:ss")
    } catch {
        $timeLbl.Text = "重连中..."
    }
}

Update-Quotes
$timer = New-Object System.Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromSeconds(5)
$timer.Add_Tick({ Update-Quotes })
$timer.Start()

$win.ShowDialog() | Out-Null
`, port)
}
