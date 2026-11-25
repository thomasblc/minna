#!/usr/bin/env python3
"""The wallet demo cut (eval/android-wallet-demo.sh recording): real speed, a title per moment, the
fingerprint prompt (black on the recording: Android forbids recording it) labelled, then the badge.

    python3 eval/android-wallet-cut.py <recording.mkv> <out.mp4> "<start>-<end>|<title>" ... [--secure <start>-<end>]
"""
import os, subprocess, sys, tempfile
from PIL import Image, ImageDraw, ImageFont

MAIN = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
# The fonts and badges come from JARVIS_ASSETS (videos/assets/Geist.ttf, docs/brand/badges/), not in git.
for root in (MAIN, os.environ.get('JARVIS_ASSETS', MAIN)):
    if os.path.exists(os.path.join(root, 'videos/assets/Geist.ttf')):
        FONT = os.path.join(root, 'videos/assets/Geist.ttf'); break
BADGE = os.path.join(os.environ.get('JARVIS_ASSETS', MAIN), 'docs/brand/badges/built-with-qvac-dark-mode-landscape-transparent.png')
W, H, PHONE_H = 1080, 1920, 1700
BG = (0x0d, 0x11, 0x0f)
COLOR = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709']

def font(size):
    f = ImageFont.truetype(FONT, size)
    try: f.set_variation_by_name('Medium')
    except Exception: pass
    return f

def band(title, path):
    img = Image.new('RGBA', (W, H - PHONE_H), (0, 0, 0, 0)); d = ImageDraw.Draw(img); f = font(58)
    d.text(((W - d.textlength(title, font=f)) / 2, (H - PHONE_H - 70) / 2), title, font=f, fill=(255, 255, 255, 255))
    img.save(path)

def secure_card(path):
    # Shown over the black frames of the system fingerprint prompt.
    img = Image.new('RGBA', (W, PHONE_H), (0, 0, 0, 0)); d = ImageDraw.Draw(img)
    f = font(64); g = font(40); t = 'Fingerprint'; u = 'The system prompt cannot be recorded'
    d.text(((W - d.textlength(t, font=f)) / 2, PHONE_H / 2 - 70), t, font=f, fill=(0x16, 0xE3, 0xC1, 255))
    d.text(((W - d.textlength(u, font=g)) / 2, PHONE_H / 2 + 20), u, font=g, fill=(0x9a, 0xa5, 0x9d, 255))
    img.save(path)

def main():
    src, out = sys.argv[1], sys.argv[2]
    rest = sys.argv[3:]
    secure = None
    if '--secure' in rest:
        i = rest.index('--secure'); secure = [float(x) for x in rest[i + 1].split('-')]; rest = rest[:i] + rest[i + 2:]
    tmp = tempfile.mkdtemp(prefix='walletcut-')
    sc = os.path.join(tmp, 'secure.png'); secure_card(sc)
    parts = []
    for k, seg in enumerate(rest):
        span, title = seg.split('|', 1); a, b = [float(x) for x in span.split('-')]
        bp = os.path.join(tmp, f'band{k}.png'); band(title, bp)
        p = os.path.join(tmp, f'{k:02d}.mp4')
        en = f"between(t,{secure[0] - a:.3f},{secure[1] - a:.3f})" if secure and secure[0] < b and secure[1] > a else '0'
        graph = (f"[0:v]trim=start={a:.3f}:duration={b - a:.3f},setpts=PTS-STARTPTS,scale=-2:{PHONE_H},pad={W}:{H}:(ow-iw)/2:{H - PHONE_H}:color=0x0d110f[p];"
                 f"[p][1:v]overlay=0:0[q];[q][2:v]overlay=0:{H - PHONE_H}:enable='{en}',format=yuv420p[v]")
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', src, '-i', bp, '-i', sc, '-f', 'lavfi', '-t', f'{b - a:.3f}', '-i', 'anullsrc=r=48000:cl=stereo',
                        '-filter_complex', graph, '-map', '[v]', '-map', '3:a', '-r', '30', '-c:v', 'libx264', '-crf', '18', *COLOR, '-c:a', 'aac', '-t', f'{b - a:.3f}', p], check=True)
        parts.append(p)
    o = os.path.join(tmp, 'outro.mp4')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-t', '2.5', '-i', f'color=c=0x0d110f:s={W}x{H}:r=30', '-i', BADGE, '-f', 'lavfi', '-t', '2.5', '-i', 'anullsrc=r=48000:cl=stereo',
                    '-filter_complex', '[1:v]scale=640:-1[b];[0:v][b]overlay=(W-w)/2:(H-h)/2,format=yuv420p[v]', '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-crf', '18', *COLOR, '-c:a', 'aac', '-t', '2.5', o], check=True)
    parts.append(o)
    lst = os.path.join(tmp, 'list.txt'); open(lst, 'w').writelines(f"file '{x}'\n" for x in parts)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', lst, '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', *COLOR, '-c:a', 'aac', '-movflags', '+faststart', out], check=True)
    print(out, subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out], capture_output=True, text=True).stdout.strip(), 's')

if __name__ == '__main__':
    main()
