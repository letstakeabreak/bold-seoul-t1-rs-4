#!/usr/bin/env python3
"""Create a local video review copy. Never modify sources or upload media."""
import argparse
import json
import math
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from fractions import Fraction
from datetime import datetime
from typing import Optional

FPS = 30
LIMIT = 59
MAX_CLIPS = 8


@dataclass
class Source:
    path: Path
    seconds: float
    width: float
    height: float
    video: int
    audio: Optional[int]


@dataclass
class Clip:
    src: Source
    start: float
    frames: int

    @property
    def length(self):
        return self.frames / FPS


def run(args, timeout=100):
    p = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, text=True, errors="replace", timeout=timeout)
    if p.returncode:
        raise ValueError("미디어를 처리하지 못했습니다. QuickTime에서 재생되는 파일인지 확인해 주세요.\n"
                         + p.stderr.strip()[-450:])
    return p.stdout


def probe(path):
    return json.loads(run(["ffprobe", "-v", "error", "-protocol_whitelist", "file",
                           "-show_format", "-show_streams", "-of", "json", str(path)], 15))


def inspect(name):
    path = Path(name).expanduser().resolve()
    if not path.is_file():
        raise ValueError(f"로컬 파일을 찾지 못했습니다. 경로를 확인해 주세요.\n{path}")
    if path.suffix.lower() not in {".mov", ".mp4", ".m4v", ".mkv", ".webm", ".avi"}:
        raise ValueError("MOV, MP4, M4V, MKV, WebM, AVI 동영상 파일을 선택해 주세요.")
    data = probe(path)
    streams = data.get("streams", [])
    v = next((s for s in streams if s["codec_type"] == "video"
              and not s.get("disposition", {}).get("attached_pic")), None)
    if not v:
        raise ValueError("재생할 영상 트랙이 없습니다.")
    a = next((s for s in streams if s["codec_type"] == "audio"), None)
    duration = float(v.get("duration") or data["format"].get("duration") or 0)
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("영상 길이를 읽을 수 없습니다. 다른 동영상으로 다시 시도해 주세요.")
    sar = v.get("sample_aspect_ratio", "1:1")
    ratio = float(Fraction(sar.replace(":", "/"))) if sar not in ("N/A", "0:1", "0:0") else 1
    width, height = v["width"] * ratio, v["height"]
    rotation = next((s["rotation"] for s in v.get("side_data_list", []) if "rotation" in s),
                    v.get("tags", {}).get("rotate", 0))
    if round(float(rotation)) % 180 == 90:
        width, height = height, width
    if min(width, height) < 2:
        raise ValueError("프레임의 크기가 너무 작습니다.")
    sound = f"오디오 트랙 {a['codec_name']}" if a else "오디오 트랙 없음"
    print(f"{path.name}  {duration:.3f}초  {width:.0f}×{height:.0f}  {v['codec_name']}  {sound}")
    if v.get("color_transfer") in ("arib-std-b67", "smpte2084"):
        print("HDR 영상입니다. 변환 전후 색과 밝기가 다를 수 있으니 결과를 비교해 주세요.")
    return Source(path, duration, width, height, v["index"], a["index"] if a else None)


def seconds(text):
    try:
        value = float(text)
        if math.isfinite(value) and value >= 0:
            return value
    except ValueError:
        pass
    raise ValueError("시각과 길이는 0 이상의 초 단위 숫자로 적어 주세요. 예를 들어 2.5입니다.")


def select(src, start, length, remaining):
    start = seconds(start)
    if start >= src.seconds:
        raise ValueError("시작 시각은 원본 영상 길이보다 짧아야 합니다.")
    available = src.seconds - start
    duration = seconds(length) if length else min(available, remaining / FPS)
    if duration > available + 0.000001:
        raise ValueError(f"시작 시각 뒤로 원본은 {available:.3f}초 남았습니다. 길이를 줄여 주세요.")
    if duration > remaining / FPS + 0.000001:
        raise ValueError(f"여유를 두고 총 {LIMIT}초까지 만듭니다. 현재 구간은 {remaining / FPS:.3f}초 이내로 줄여 주세요.")
    frames = math.floor(duration * FPS + 0.000001)
    if frames < 6:
        raise ValueError("각 구간에 0.2초 이상이 필요합니다. 시작 시각을 앞당기거나 길이를 늘려 주세요.")
    print(f"  사용할 구간은 {start:.3f}초부터 {start + frames / FPS:.3f}초까지입니다.")
    return Clip(src, start, frames)


def fit(src, w, h):
    scale = min(w / src.width, h / src.height)
    return tuple(max(2, round(dim * scale / 2) * 2) for dim in (src.width, src.height))


def join(clips, mute, output):
    first = clips[0].src
    landscape = first.width >= first.height
    maxw, maxh = (1920, 1080) if landscape else (1080, 1920)
    w, h = fit(first, min(maxw, int(first.width) // 2 * 2), min(maxh, int(first.height) // 2 * 2))
    audio = not mute and any(c.src.audio is not None for c in clips)
    frames = sum(c.frames for c in clips)
    command = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-xerror", "-n"]
    graph, inputs, photos, positions = [], [], [], []
    offset = 0
    for i, c in enumerate(clips):
        command += ["-protocol_whitelist", "file", "-ss", str(c.start), "-t", str(c.length),
                    "-threads", "2", "-i", str(c.src.path)]
        width, height = fit(c.src, w, h)
        video = f"[{i}:{c.src.video}]setpts=PTS-STARTPTS,fps={FPS}:eof_action=pass,trim=end_frame={c.frames},"
        # Branch before resizing so that stills keep their own orientation and detail.
        marks = [n for n in (0, frames // 2, frames - 1) if offset <= n < offset + c.frames]
        if marks:
            labels = "".join(f"[pick{n}]" for n in marks)
            graph.append(video + f"split={len(marks)+1}[play{i}]" + labels)
            video = f"[play{i}]"
            for n in marks:
                name = f"still-{len(positions)+1:02d}.jpg"
                graph.append(f"[pick{n}]trim=start_frame={n-offset}:end_frame={n-offset+1},"
                             f"setpts=PTS-STARTPTS,scale={round(c.src.width)}:{round(c.src.height)},"
                             f"setsar=1[jpg{n}]")
                photos += ["-map", f"[jpg{n}]", "-map_metadata", "-1", "-frames:v", "1",
                           "-q:v", "2", "-threads", "1", "-update", "1", str(output.parent / name)]
                positions.append(f"{name}  변환본 {n/FPS:.3f}초  구간 {i+1}")
        offset += c.frames
        graph.append(video + f"scale={width}:{height},setsar=1,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black,"
                     f"format=yuv420p[v{i}]")
        inputs.append(f"[v{i}]")
        if audio:
            source = (f"[{i}:{c.src.audio}]aresample=48000:async=1:first_pts=0,"
                      "aformat=sample_fmts=fltp:channel_layouts=stereo,apad"
                      if c.src.audio is not None else "anullsrc=r=48000:cl=stereo")
            graph.append(f"{source},atrim=end_sample={c.frames * (48000 // FPS)},asetpts=N/SR/TB[a{i}]")
            inputs.append(f"[a{i}]")
    labels = "[v][a]" if audio else "[v]"
    graph.append("".join(inputs) + f"concat=n={len(clips)}:v=1:a={int(audio)}" + labels)
    command += ["-filter_complex_threads", "3", "-filter_complex", ";".join(graph), "-map", "[v]"]
    if audio:
        command += ["-map", "[a]", "-c:a", "aac", "-b:a", "160k"]
    command += ["-t", str(frames / FPS), "-map_metadata", "-1", "-map_chapters", "-1",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", str(FPS), "-threads", "4",
                "-preset", "veryfast", "-crf", "18", "-movflags", "+faststart", str(output)]
    run(command + photos)
    info = probe(output)
    v = next((s for s in info["streams"] if s["codec_type"] == "video"), {})
    a = next((s for s in info["streams"] if s["codec_type"] == "audio"), {})
    duration = float(info["format"]["duration"])
    count = int(v.get("nb_frames", 0))
    if (v.get("codec_name") != "h264" or (v.get("width"), v.get("height")) != (w, h)
            or bool(a) != audio or (a and a.get("codec_name") != "aac")
            or duration > LIMIT or abs(duration - frames / FPS) > 0.11 or abs(count - frames) > 3):
        raise ValueError("변환본의 길이, 화면 또는 소리가 지정과 다릅니다. 원본 구간을 다시 확인해 주세요.")
    return duration, w, h, audio, positions


def ask_clips():
    print("시연 영상 준비  |  로컬 변환만 합니다. 원본은 그대로 두고 매번 새 폴더를 만듭니다.")
    print("영상 한 개씩 끌어 놓고 엔터를 누르세요. 이어 붙일 순서대로 최대 8개까지 넣을 수 있습니다.")
    clips, left = [], LIMIT * FPS
    for _ in range(MAX_CLIPS):
        prompt = "첫 원본 경로  " if not clips else "다음 원본 경로  (끝내려면 엔터)  "
        raw = input(prompt).strip()
        if not raw:
            if not clips:
                raise ValueError("영상 선택을 취소했습니다.")
            break
        paths = [raw] if Path(raw).expanduser().is_file() else shlex.split(raw)
        if len(paths) != 1:
            raise ValueError("영상 한 개씩 끌어 놓아 주세요.")
        src = inspect(paths[0])
        start = seconds(input("시작할 시각을 초로 적으세요. (기본 0)  ").strip() or "0")
        if start >= src.seconds:
            raise ValueError("시작 시각이 영상 길이를 넘습니다.")
        maxlen = min(left / FPS, src.seconds - start)
        length = input(f"쓸 길이를 초로 적으세요. (엔터를 누르면 최대 {maxlen:.3f}초)  ").strip()
        clip = select(src, start, length, left)
        clips.append(clip)
        left -= clip.frames
        if left < 6:
            break
    return clips


def main():
    p = argparse.ArgumentParser(description="로봇팔 시연 영상과 사진을 오프라인으로 준비합니다.")
    p.add_argument("source", nargs="?", help="영상 파일 한 개. 비우면 대화식 실행")
    p.add_argument("--inspect", action="store_true", help="원본의 길이, 화면과 오디오 트랙만 확인")
    p.add_argument("--start", help="원본 시작 시각(초)")
    p.add_argument("--length", help="쓸 길이(초). 기본은 남은 구간에서 최대 59초")
    p.add_argument("--clip", nargs=3, action="append", metavar=("FILE", "START", "SECONDS"),
                   help="원본, 시작 초, 길이 초를 순서대로 지정. 최대 8회 반복")
    p.add_argument("--mute", action="store_true", help="모든 구간의 소리 제거")
    p.add_argument("--out", type=Path, help="새 결과 폴더를 만들 상위 폴더. 기본은 첫 원본 옆")
    args = p.parse_args()
    for binary in ("ffprobe", "ffmpeg"):
        if not shutil.which(binary):
            raise ValueError(f"{binary} 실행 파일을 찾지 못했습니다. ffmpeg가 설치된 맥에서 실행해 주세요.")
    if args.clip and (args.source or args.start is not None or args.length is not None or args.inspect):
        p.error("--clip은 단일 파일 방식과 함께 쓸 수 없습니다.")
    if not args.source and not args.clip and (args.inspect or args.start is not None or args.length is not None):
        p.error("원본 영상 경로를 적어 주세요.")
    mute = args.mute
    if args.source:
        src = inspect(args.source)
        if args.inspect:
            return
        clips = [select(src, args.start or "0", args.length, LIMIT * FPS)]
    elif args.clip:
        if len(args.clip) > MAX_CLIPS:
            raise ValueError("한 번에 8개 이하의 구간을 선택해 주세요.")
        clips, left = [], LIMIT * FPS
        for filename, start, length in args.clip:
            clip = select(inspect(filename), start, length, left)
            clips.append(clip)
            left -= clip.frames
    else:
        clips = ask_clips()
        if not mute and any(c.src.audio is not None for c in clips):
            mute = input("현장 소리를 남기려면 y를 누르세요. (기본 무음)  ").strip().lower() != "y"
    parent = args.out.expanduser().resolve() if args.out else clips[0].src.path.parent
    if not parent.is_dir():
        raise ValueError("결과를 저장할 상위 폴더가 없습니다.")
    folder = Path(tempfile.mkdtemp(prefix=datetime.now().strftime("T1-demo_%H%M%S_"), dir=parent))
    print(f"작업 폴더  {folder}", flush=True)
    partial = folder / "검수전.mp4"
    duration, w, h, audio, positions = join(clips, mute, partial)
    video = partial.rename(folder / "demo.mp4")
    status = f"demo.mp4  {duration:.3f}초  {w}×{h}  H.264  {FPS}fps  {'AAC' if audio else '무음'}"
    print(status, flush=True)
    files = [folder / f"still-{i:02d}.jpg" for i in (1, 2, 3)]
    if not all(f.is_file() and f.stat().st_size for f in files):
        raise ValueError("영상은 저장했습니다. 사진 일부를 추출하지 못해 영상에서 해당 장면을 확인해야 합니다.")
    notes = ["내부 검수 기록", status, *positions, "", "첫 파일부터 입력한 순서로 원본 시각을 표시합니다."]
    for i, c in enumerate(clips, 1):
        notes.append(f"구간 {i}  원본 {c.start:.3f}초부터 {c.start+c.length:.3f}초까지")
    notes += ["", "영상에 나온 사람의 동의와 화면의 민감한 정보를 확인합니다.",
              "구간을 이어 붙였다면 단일 연속 시연과 구분해서 설명합니다.",
              "파일 전체를 재생한 뒤 공개 여부를 직접 결정합니다. 업로드와 제출은 하지 않았습니다."]
    (folder / "검수.txt").write_text("\n".join(notes) + "\n", encoding="utf-8")
    print("사진 세 장과 검수 기록을 저장했습니다. 영상을 처음부터 끝까지 확인해 주세요.")
    print("결과 폴더  " + str(folder))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, EOFError, subprocess.TimeoutExpired, KeyboardInterrupt) as e:
        print(f"중단했습니다. {e}\n원본 파일은 바꾸지 않았습니다.", file=sys.stderr)
        sys.exit(1)
