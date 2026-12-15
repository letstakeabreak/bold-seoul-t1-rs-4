"""Small control panel (default: flat 16:9 crop of the left eye, no lens circles) for Quest mirroring: start/stop the scrcpy viewer and record clips.

Run:  python3 teleop/mirror_panel.py [--serial SERIAL] [--out ~/Desktop]
Recording runs a second, headless scrcpy session, so the viewer keeps running while recording.
"""
import argparse
import datetime
import os
import shutil
import signal
import subprocess
import tkinter as tk

SCRCPY = shutil.which("scrcpy") or "/opt/homebrew/bin/scrcpy"
ADB = shutil.which("adb") or "/opt/homebrew/bin/adb"
LEFT_EYE_CROP = "1600:900:232:654"


class Panel:
    def __init__(self, root, serial, out_dir):
        self.root, self.serial, self.out_dir = root, serial, out_dir
        self.view = None
        self.rec = None
        self.rec_path = None
        self.rec_start = None

        root.title("Quest mirror")
        root.attributes("-topmost", True)
        root.resizable(False, False)

        self.both_eyes = tk.BooleanVar(value=False)
        self.rec_both = tk.BooleanVar(value=False)

        f = tk.Frame(root, padx=10, pady=8)
        f.pack()
        self.view_btn = tk.Button(f, text="Start view", width=14, command=self.toggle_view)
        self.view_btn.grid(row=0, column=0, padx=4, pady=4)
        tk.Checkbutton(f, text="Both eyes (raw)", variable=self.both_eyes).grid(row=0, column=1, sticky="w")
        self.rec_btn = tk.Button(f, text="●  Record", width=14, fg="red", command=self.toggle_rec)
        self.rec_btn.grid(row=1, column=0, padx=4, pady=4)
        tk.Checkbutton(f, text="Both eyes (raw)", variable=self.rec_both).grid(row=1, column=1, sticky="w")
        tk.Button(f, text="Open folder", width=14, command=lambda: subprocess.Popen(["open", self.out_dir])).grid(
            row=2, column=0, padx=4, pady=4)
        self.status = tk.Label(f, text="idle", anchor="w", width=34)
        self.status.grid(row=3, column=0, columnspan=2, sticky="w", pady=(6, 0))

        root.protocol("WM_DELETE_WINDOW", self.quit)
        self.tick()

    def base_cmd(self):
        cmd = [SCRCPY, "--no-audio"]
        if self.serial:
            cmd += ["-s", self.serial]
        return cmd

    def toggle_view(self):
        if self.view and self.view.poll() is None:
            self.view.send_signal(signal.SIGINT)
            return
        cmd = self.base_cmd() + ["--max-fps=30", "--window-title", "Quest view"]
        cmd += ["--max-size=1600"] if self.both_eyes.get() else [f"--crop={LEFT_EYE_CROP}"]
        self.view = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def toggle_rec(self):
        if self.rec and self.rec.poll() is None:
            # SIGINT lets scrcpy finalize the mp4 (writes the moov atom).
            self.rec.send_signal(signal.SIGINT)
            self.status.config(text="finishing file...")
            return
        stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        self.rec_path = os.path.join(self.out_dir, f"quest_{stamp}.mp4")
        cmd = self.base_cmd() + ["--no-window", "--no-control", "--max-fps=30", "--record", self.rec_path]
        cmd += ["--max-size=1600"] if self.rec_both.get() else [f"--crop={LEFT_EYE_CROP}"]
        self.rec = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.rec_start = datetime.datetime.now()

    def tick(self):
        view_on = self.view is not None and self.view.poll() is None
        self.view_btn.config(text="Stop view" if view_on else "Start view")
        rec_on = self.rec is not None and self.rec.poll() is None
        if rec_on:
            secs = int((datetime.datetime.now() - self.rec_start).total_seconds())
            size = os.path.getsize(self.rec_path) if os.path.exists(self.rec_path) else 0
            self.rec_btn.config(text="■  Stop", fg="black")
            note = "  (no frames: wear headset)" if secs >= 4 and size == 0 else ""
            self.status.config(text=f"REC {secs // 60:02d}:{secs % 60:02d}  {size / 1e6:.1f} MB{note}")
        else:
            self.rec_btn.config(text="●  Record", fg="red")
            if self.rec is not None and self.rec_path:
                size = os.path.getsize(self.rec_path) if os.path.exists(self.rec_path) else 0
                self.status.config(text=f"saved {os.path.basename(self.rec_path)} ({size / 1e6:.1f} MB)")
                self.rec = None
        self.root.after(500, self.tick)

    def quit(self):
        for p in (self.rec, self.view):
            if p and p.poll() is None:
                p.send_signal(signal.SIGINT)
        for p in (self.rec, self.view):
            if p:
                try:
                    p.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    p.kill()
        self.root.destroy()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--serial", default=None, help="adb serial (default: the only device)")
    ap.add_argument("--out", default=os.path.expanduser("~/Desktop"))
    args = ap.parse_args()
    serial = args.serial
    if serial is None:
        # Prefer USB when both USB and Wi-Fi adb are connected.
        lines = subprocess.run([ADB, "devices"], capture_output=True, text=True).stdout.splitlines()[1:]
        devs = [l.split()[0] for l in lines if l.strip().endswith("device")]
        usb = [d for d in devs if ":" not in d]
        serial = (usb or devs or [None])[0]
    os.makedirs(args.out, exist_ok=True)
    root = tk.Tk()
    Panel(root, serial, args.out)
    root.mainloop()


if __name__ == "__main__":
    main()
