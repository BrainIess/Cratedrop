// CrateDrop for Windows: opens your server in its own Edge or Chrome window. The server appends its address to this file.
package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
	"unsafe"
)

var version = "dev"

func say(text string) {
	t, _ := syscall.UTF16PtrFromString(text)
	c, _ := syscall.UTF16PtrFromString("CrateDrop")
	syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(c)), 0x40)
}

func main() {
	self, _ := os.Executable()
	data, _ := os.ReadFile(self)
	marker := []byte("\nCD" + "URL:")
	i := bytes.LastIndex(data, marker)
	if i < 0 {
		say("Download this app from your CrateDrop site so it knows where to connect.")
		return
	}
	url := string(data[i+len(marker):])
	client := http.Client{Timeout: 3 * time.Second}
	if r, err := client.Get(url + "/api/app-version"); err == nil {
		var v struct{ Version string }
		if json.NewDecoder(r.Body).Decode(&v) == nil && v.Version != "" && v.Version != version {
			say("A newer app is available. Download it again from Settings in CrateDrop.")
		}
		r.Body.Close()
	}
	for _, root := range []string{os.Getenv("ProgramFiles(x86)"), os.Getenv("ProgramFiles"), os.Getenv("LocalAppData")} {
		for _, p := range []string{`Microsoft\Edge\Application\msedge.exe`, `Google\Chrome\Application\chrome.exe`} {
			browser := filepath.Join(root, p)
			if _, err := os.Stat(browser); err == nil && exec.Command(browser, "--app="+url).Start() == nil {
				return
			}
		}
	}
	exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
}
