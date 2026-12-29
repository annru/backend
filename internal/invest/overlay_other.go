//go:build !windows

package invest

import (
	"net/http"

	"homeserver/internal/util"
)

func (s *service) handleOverlay(w http.ResponseWriter, r *http.Request) {
	util.WriteJSON(w, 200, map[string]any{"active": false, "supported": false})
}
