package api_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/J3vb/OwnCord/Server/api"
)

func TestMediaSuffix_VaryStarSurvivesHandlerVaryAndFlush(t *testing.T) {
	t.Parallel()
	handlers := map[string]http.HandlerFunc{
		"header then body": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Vary", "Origin")
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, "x")
		},
		"body only": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Add("Vary", "Origin")
			w.Header().Add("Vary", "Accept")
			_, _ = io.WriteString(w, "x")
		},
		"flush first": func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Vary", "Origin")
			_ = http.NewResponseController(w).Flush()
			_, _ = io.WriteString(w, "x")
		},
		"error status": func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusNotFound)
		},
	}
	for name, h := range handlers {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			rr := httptest.NewRecorder()
			api.MediaSuffix()(h).ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/api/v1/files/abc.png", nil))
			requireVaryStar(t, rr)
		})
	}

	t.Run("a reply written outside it, as a recovered panic's", func(t *testing.T) {
		t.Parallel()
		rr := httptest.NewRecorder()
		panics := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("boom") })
		recovering := func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				defer func() {
					if recover() != nil {
						w.WriteHeader(http.StatusInternalServerError)
					}
				}()
				next.ServeHTTP(w, r)
			})
		}
		recovering(api.MediaSuffix()(panics)).ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/api/v1/files/abc.png", nil))
		requireVaryStar(t, rr)
	})

	t.Run("a canonical path is left alone", func(t *testing.T) {
		t.Parallel()
		rr := httptest.NewRecorder()
		api.MediaSuffix()(handlers["header then body"]).ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/api/v1/files/abc", nil))
		if got := rr.Header().Values("Vary"); len(got) != 1 || got[0] != "Origin" {
			t.Errorf("Vary = %q, want [Origin]", got)
		}
	})
}
