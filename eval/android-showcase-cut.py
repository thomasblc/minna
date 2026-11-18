#!/usr/bin/env python3
"""
The showcase cut: every feature of a showcase run (eval/android-showcase.sh) in 90 s or less.

For each request: the question being typed and the answer play at real speed; the wait in between
(BotPsy thinking on the phone's CPU, a route, a picture) is sped up, and says so ("x12"). The
feature's name sits above the phone. The "Built with QVAC" badge closes the film.

    python3 eval/android-showcase-cut.py recordings/showcase-<time> [--max 90] [--skip 3,8] [--retake <dir>]

--real: nothing sped up. Each request plays at real speed from the typing to the answer, held
2.6 s; --max is then ignored (the length is what the phone takes).

--retake <dir>: a second run (ONLY="3 7" bash .../android-showcase.sh) whose steps replace the same
numbers in the first one (a wrong web answer, a model miss).
"""
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
FONT = os.path.join(ROOT, 'videos/assets/Geist.ttf')
BADGE = os.path.join(ROOT, 'docs/brand/badges/built-with-qvac-dark-mode-landscape.png')
W, H = 1080, 1920          # 9:16
PHONE_H = 1700             # the phone's screen, under the title band
BG = '0x0d110f'            # Jarvis's background
ACQUA = '0x16E3C1'
COLOR = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709']


def parse(steps_log):
    """[{n, title, turns: [(typed_at, done_at, done_text)]}] from steps.log."""
    steps, cur, typed = [], None, None
    for line in open(steps_log):
        m = re.match(r'^([\d.]+) (STEP|TYPE|DONE|TIMEOUT|NO YES)\s?(.*)$', line.rstrip())
        if not m:
            continue
        t, kind, rest = float(m.group(1)), m.group(2), m.group(3)
        if kind == 'STEP':
            n, title = rest.split(' ', 1)
            cur = {'n': int(n), 'title': title, 'turns': [], 'bad': False}
            steps.append(cur)
        elif kind == 'TYPE' and cur:
            typed = t
        elif kind == 'DONE' and cur and typed is not None:
            cur['turns'].append((typed, t, rest))
            typed = None
        elif kind in ('TIMEOUT', 'NO YES') and cur:
            cur['bad'] = True
    return steps


_bands = {}


def band(title, tag, tmp):
    """The title band as a PNG (this ffmpeg has no drawtext): the feature's name, the speed when sped up."""
    if (title, tag) in _bands:
        return _bands[(title, tag)]
    from PIL import Image, ImageDraw, ImageFont
    img = Image.new('RGBA', (W, H - PHONE_H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    f = ImageFont.truetype(FONT, 58)
    try:
        f.set_variation_by_name('Medium')
    except Exception:
        pass
    d.text(((W - d.textlength(title, font=f)) / 2, (H - PHONE_H - 70) / 2), title, font=f, fill=(255, 255, 255, 255))
    if tag:
        g = ImageFont.truetype(FONT, 44)
        d.text((W - 48 - d.textlength(tag, font=g), (H - PHONE_H - 52) / 2), tag, font=g, fill=(0x16, 0xE3, 0xC1, 255))
    path = os.path.join(tmp, f'band-{len(_bands)}.png')
    img.save(path)
    _bands[(title, tag)] = path
    return path


def segment(src, out, start, dur, speed, title, tag=None, tmp='.'):
    """One piece of the film: [start, start + dur) of the recording, played `speed` times faster."""
    vf = [
        f'trim=start={start:.3f}:duration={dur:.3f}', 'setpts=PTS-STARTPTS',
        f'setpts=PTS/{speed:.4f}', f'scale=-2:{PHONE_H}',
        f'pad={W}:{H}:(ow-iw)/2:{H - PHONE_H}:color={BG}',
    ]
    length = dur / speed
    graph = f"[0:v]{','.join(vf)}[p];[p][1:v]overlay=0:0,format=yuv420p[v]"
    cmd = ['ffmpeg', '-v', 'error', '-y', '-i', src, '-i', band(title, tag, tmp)]
    if speed == 1:
        cmd += ['-filter_complex', f"{graph};[0:a]atrim=start={start:.3f}:duration={dur:.3f},asetpts=PTS-STARTPTS,aresample=48000[a]", '-map', '[v]', '-map', '[a]']
    else:
        # Sped-up waits are silent (a voice at x12 is noise).
        cmd += ['-f', 'lavfi', '-t', f'{length:.3f}', '-i', 'anullsrc=r=48000:cl=stereo',
                '-filter_complex', graph, '-map', '[v]', '-map', '2:a']
    cmd += ['-r', '30', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', *COLOR, '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2', '-t', f'{length:.3f}', out]
    subprocess.run(cmd, check=True)
    return length


def outro(out, seconds=2.5):
    cmd = ['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-t', str(seconds), '-i', f'color=c={BG}:s={W}x{H}:r=30',
           '-i', BADGE, '-f', 'lavfi', '-t', str(seconds), '-i', 'anullsrc=r=48000:cl=stereo',
           '-filter_complex', f'[1:v]scale=760:-1[b];[0:v][b]overlay=(W-w)/2:(H-h)/2,format=yuv420p[v]',
           '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-crf', '18', *COLOR, '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-t', str(seconds), out]
    subprocess.run(cmd, check=True)
    return seconds


def main():
    rec = sys.argv[1]
    limit = float(sys.argv[sys.argv.index('--max') + 1]) if '--max' in sys.argv else 90.0
    skip = {int(x) for x in sys.argv[sys.argv.index('--skip') + 1].split(',')} if '--skip' in sys.argv else set()
    retakes = [sys.argv[i + 1] for i, a in enumerate(sys.argv) if a == '--retake']
    steps = [dict(s, src=os.path.join(rec, 'screen.mkv')) for s in parse(os.path.join(rec, 'steps.log'))]
    for r in retakes:
        for s in parse(os.path.join(r, 'steps.log')):
            if s['turns'] and not s['bad']:
                steps = [x for x in steps if x['n'] != s['n']] + [dict(s, src=os.path.join(r, 'screen.mkv'))]
    steps = sorted([s for s in steps if s['turns'] and s['n'] not in skip and not s['bad']], key=lambda s: s['n'])
    # Real-speed parts: typing (first turn of a step longer than a "yes"), answer held on screen.
    TYPE_S, YES_S, WAIT_S, HOLD_S, END_S = 1.1, 0.5, 0.6, 2.6, 2.5
    turns = sum(len(s['turns']) for s in steps)
    firsts = len(steps)
    total = firsts * TYPE_S + (turns - firsts) * YES_S + turns * (WAIT_S + HOLD_S) + END_S
    k = min(1.0, (limit - 0.5 - END_S - turns * WAIT_S) / (total - END_S - turns * WAIT_S))
    print(f'{len(steps)} features, {turns} turns, planned {total:.1f} s, scale {k:.2f}')
    tmp = tempfile.mkdtemp(prefix='showcase-')
    parts, length = [], 0.0
    if '--real' in sys.argv:
        for s in steps:
            for typed, done, _ in s['turns']:
                a = max(0.0, typed - 0.3)
                p = os.path.join(tmp, f'{len(parts):03d}.mp4')
                length += segment(s['src'], p, a, done - a + HOLD_S, 1, s['title'], tmp=tmp); parts.append(p)
        steps = []
    for s in steps:
        for i, (typed, done, _) in enumerate(s['turns']):
            show = (TYPE_S if i == 0 else YES_S) * k
            hold = HOLD_S * k
            a = max(0.0, typed - 0.3)
            wait_from = a + show
            wait = max(0.0, done - wait_from)
            p = os.path.join(tmp, f'{len(parts):03d}.mp4')
            length += segment(s['src'], p, a, show, 1, s['title'], tmp=tmp); parts.append(p)
            if wait > 0.2:
                speed = max(1.0, wait / WAIT_S)
                p = os.path.join(tmp, f'{len(parts):03d}.mp4')
                length += segment(s['src'], p, wait_from, wait, speed, s['title'], f'×{round(speed)}' if speed >= 2 else None, tmp=tmp); parts.append(p)
            p = os.path.join(tmp, f'{len(parts):03d}.mp4')
            length += segment(s['src'], p, max(done, wait_from), hold, 1, s['title'], tmp=tmp); parts.append(p)
    p = os.path.join(tmp, f'{len(parts):03d}.mp4')
    length += outro(p); parts.append(p)
    lst = os.path.join(tmp, 'list.txt')
    with open(lst, 'w') as f:
        f.writelines(f"file '{x}'\n" for x in parts)
    out = os.path.join(rec, 'showcase.mp4')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', lst, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', *COLOR,
                    '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out], check=True)
    real = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out], capture_output=True, text=True).stdout)
    print(f'{out}: {real:.1f} s')


if __name__ == '__main__':
    main()
