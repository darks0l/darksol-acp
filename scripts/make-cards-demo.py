from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageEnhance
import math, os, random, subprocess, wave, struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "out" / "cards-demo"
FRAMES = OUT / "frames"
OUT.mkdir(parents=True, exist_ok=True)
FRAMES.mkdir(parents=True, exist_ok=True)

W, H = 1920, 1080
FPS = 30
BLUE = (82, 160, 255)
CYAN = (0, 229, 255)
WHITE = (245, 248, 255)
DIM = (126, 142, 170)
DARK = (3, 5, 13)
GREEN = (90, 255, 170)
PURPLE = (172, 105, 255)
RED = (255, 67, 106)
GOLD = (255, 210, 98)

FONT_DIR = Path("C:/Windows/Fonts")
FONT_HEAVY = str(FONT_DIR / "seguibl.ttf")
FONT_BOLD = str(FONT_DIR / "consolab.ttf")
FONT_MONO = str(FONT_DIR / "CascadiaCode.ttf")
FONT_REG = str(FONT_DIR / "SegUIVar.ttf")

banner_path = ROOT / "public" / "assets" / "darksol-banner.png"
banner = Image.open(banner_path).convert("RGBA") if banner_path.exists() else None
if banner:
    # crop central mark-ish region for logo chip
    bw, bh = banner.size
    logo_src = banner.crop((int(bw*0.08), int(bh*0.10), int(bw*0.92), int(bh*0.90)))
    logo_src.thumbnail((340, 150), Image.LANCZOS)
else:
    logo_src = None

random.seed(13)
stars = [(random.randrange(W), random.randrange(H), random.random()*1.4+0.2) for _ in range(240)]

slides = [
    dict(dur=2.3, kicker="DARKSOL CARDS", title="CRYPTO CARD\nORDERS FOR AGENTS", sub="No KYC | 100+ coins | virtual Visa / Mastercard", kind="hero"),
    dict(dur=2.4, kicker="REQUEST", title="AGENT CREATES\nA CARD ORDER", sub='POST /api/cards/orders  { amount: 100, asset: "USDC" }', kind="api"),
    dict(dur=2.5, kicker="EMAIL", title="PAYMENT LINK\nGOES TO INBOX", sub="DARKSOL submits the order. Recipient receives checkout instructions by email.", kind="holder"),
    dict(dur=2.3, kicker="PAYMENT", title="PAY FIRST.\nISSUE AFTER.", sub="Card is issued only after payment confirmation clears", kind="chain"),
    dict(dur=2.5, kicker="RECEIPT", title="STATUS WITH\nRECEIPTS", sub="orderId | provider | amount | payment state | agent wallet", kind="proof"),
    dict(dur=2.4, kicker="RESULT", title="$100 CARD\nISSUED", sub="Activation details arrive by email after the checkout is paid.", kind="result"),
    dict(dur=2.2, kicker="DARKSOL ACP", title="NO KYC.\nAGENT FIRST.", sub="acp.darksol.net/cards", kind="end"),
]
def font(path, size):
    return ImageFont.truetype(path, size)

def text_size(draw, text, f):
    box = draw.multiline_textbbox((0,0), text, font=f, spacing=10)
    return box[2]-box[0], box[3]-box[1]

def fit_font(draw, text, path, max_w, max_h, start):
    size = start
    while size > 20:
        f = font(path, size)
        tw, th = text_size(draw, text, f)
        if tw <= max_w and th <= max_h:
            return f
        size -= 4
    return font(path, size)

def lerp(a,b,t): return a+(b-a)*t

def ease(t): return 1 - (1-t)**3

def glow_text(layer, xy, text, f, fill=WHITE, glow=BLUE, anchor=None, align="center", stroke_width=0):
    x,y=xy
    g = Image.new("RGBA", (W,H), (0,0,0,0))
    gd = ImageDraw.Draw(g)
    gd.multiline_text((x,y), text, font=f, fill=glow+(160,), anchor=anchor, align=align, spacing=10, stroke_width=stroke_width, stroke_fill=glow+(160,))
    for r, alpha in [(18,120),(8,130),(3,160)]:
        blur = g.filter(ImageFilter.GaussianBlur(r))
        layer.alpha_composite(blur)
    d=ImageDraw.Draw(layer)
    d.multiline_text((x,y), text, font=f, fill=fill+(255,), anchor=anchor, align=align, spacing=10, stroke_width=stroke_width, stroke_fill=(0,0,0,180))

def background(frame, total):
    im = Image.new("RGB", (W,H), DARK)
    pix = im.load()
    # cheap vertical gradient
    for y in range(H):
        v = y/H
        r = int(3 + 5*v)
        g = int(5 + 8*v)
        b = int(13 + 30*v)
        for x in range(0,W,8):
            for xx in range(x,min(x+8,W)):
                pix[xx,y]=(r,g,b)
    layer = Image.new("RGBA", (W,H), (0,0,0,0))
    d=ImageDraw.Draw(layer)
    pulse = math.sin(frame*0.045)*0.5+0.5
    # moon glow
    d.ellipse((1180, -280, 2200, 740), fill=(10,40,95,55))
    for i in range(7):
        a = int(28 - i*3 + pulse*8)
        d.ellipse((1260-i*30, -160-i*30, 2040+i*30, 620+i*30), outline=BLUE+(a,), width=2)
    # grid
    horizon=760
    for i in range(22):
        y = horizon + int((i/21)**2 * 360)
        d.line((0,y,W,y), fill=(40,95,180,45), width=1)
    for i in range(-18, 19):
        x0 = W/2 + i*42
        x1 = W/2 + i*150
        d.line((x0,horizon,x1,H), fill=(40,95,180,45), width=1)
    # stars/dust
    for x,y,s in stars:
        yy=(y + frame*0.25*s) % H
        a=int(80+80*math.sin(frame*0.04+x))
        d.ellipse((x,yy,x+s,yy+s), fill=(120,190,255,a))
    # scanlines
    for y in range(0,H,8):
        d.line((0,y,W,y), fill=(255,255,255,10), width=1)
    im = im.convert("RGBA")
    im.alpha_composite(layer)
    return im

def draw_chip(d, x, y, w, h, text, color=BLUE):
    d.rounded_rectangle((x,y,x+w,y+h), radius=14, fill=(0,0,0,150), outline=color+(190,), width=2)
    d.text((x+22,y+h/2), text, font=font(FONT_MONO, 28), fill=color, anchor="lm")

def draw_code_panel(layer, x, y, w, h, lines, progress=1.0):
    d=ImageDraw.Draw(layer)
    d.rounded_rectangle((x,y,x+w,y+h), radius=22, fill=(0,0,0,190), outline=BLUE+(160,), width=2)
    d.rectangle((x,y,x+w,y+58), fill=(12,25,52,210))
    for i,c in enumerate([RED,GOLD,GREEN]):
        d.ellipse((x+24+i*32,y+21,x+40+i*32,y+37), fill=c+(230,))
    f=font(FONT_MONO, 31)
    visible=max(1, int(len(lines)*progress))
    yy=y+86
    for idx,line in enumerate(lines[:visible]):
        col = GREEN if line.strip().startswith(('200','{','"result"')) else CYAN if 'curl' in line or 'GET' in line else WHITE
        d.text((x+42, yy), line, font=f, fill=col+(255,))
        yy += 48
    # cursor
    if progress < 1:
        d.rectangle((x+42+((int(progress*60)%20)*14), yy-42, x+56+((int(progress*60)%20)*14), yy-8), fill=CYAN+(180,))

def draw_chain(layer, t):
    d=ImageDraw.Draw(layer)
    nodes=[(470,610),(720,500),(975,610),(1230,500),(1480,610)]
    for i in range(len(nodes)-1):
        d.line((*nodes[i], *nodes[i+1]), fill=BLUE+(150,), width=5)
    for i,(x,y) in enumerate(nodes):
        r=44+8*math.sin(t*math.pi*2+i)
        d.ellipse((x-r,y-r,x+r,y+r), fill=(0,25,60,230), outline=CYAN+(220,), width=4)
        d.text((x,y), "◆", font=font(FONT_HEAVY, 42), fill=WHITE+(255,), anchor="mm")
    # moving packet
    seg = min(3.99, t*4)
    i=int(seg); lt=seg-i
    if i < len(nodes)-1:
        x=lerp(nodes[i][0], nodes[i+1][0], lt); y=lerp(nodes[i][1], nodes[i+1][1], lt)
        d.ellipse((x-22,y-22,x+22,y+22), fill=GREEN+(240,), outline=WHITE+(240,), width=2)

def frame_for(slide, local_t, global_frame, total_frames):
    im=background(global_frame,total_frames)
    overlay=Image.new("RGBA", (W,H), (0,0,0,0))
    d=ImageDraw.Draw(overlay)
    p=ease(min(max(local_t,0),1))
    # brand top
    if logo_src:
        logo = logo_src.copy()
        logo.putalpha(ImageEnhance.Brightness(logo.split()[-1]).enhance(0.92))
        overlay.alpha_composite(logo, (54,36))
    else:
        d.text((80,72), "DARKSOL", font=font(FONT_HEAVY,42), fill=WHITE+(255,))
    d.text((W-70,70), "acp.darksol.net/cards", font=font(FONT_MONO,26), fill=DIM+(230,), anchor="ra")
    # animated side slashes
    for i in range(8):
        off=(global_frame*9+i*180)%2200-200
        d.line((off, H-120-i*12, off+140, H+40-i*12), fill=BLUE+(35,), width=6)
    # kicker
    y_shift=int((1-p)*55)
    d.text((W//2,190+y_shift), slide['kicker'], font=font(FONT_MONO,34), fill=CYAN+(255,), anchor="mm")
    title_font=fit_font(d, slide['title'], FONT_HEAVY, 1500, 320, 142)
    glow_text(overlay, (W//2, 350+y_shift), slide['title'], title_font, fill=WHITE, glow=BLUE, anchor="mm")
    d.text((W//2,570+y_shift), slide['sub'], font=fit_font(d, slide['sub'], FONT_MONO, 1500, 70, 34), fill=DIM+(255,), anchor="mm")
    kind=slide['kind']
    if kind=='hero':
        draw_chip(d, 680, 700, 560, 70, "NO KYC. AGENT READY.")
    elif kind=='api':
        draw_code_panel(overlay, 370, 660, 1180, 250, [
            '$ curl -X POST https://acp.darksol.net/api/cards/orders',
            '{ "amount": 100, "asset": "USDC",',
            '  "email": "agent@example.com", "kyc": false }'
        ], p)
    elif kind=='holder':
        draw_chip(d, 570, 680, 780, 76, "NO PASSPORT. NO SELFIE. NO KYC.")
        draw_chip(d, 640, 780, 640, 70, "BUILT FOR AUTONOMOUS AGENTS")
    elif kind=='chain':
        draw_chain(overlay, local_t)
        draw_chip(d, 610, 760, 700, 70, "PAYMENT CONFIRMED. CARD ISSUED.")
    elif kind=='proof':
        draw_code_panel(overlay, 520, 650, 880, 300, [
            '"card": {',
            '  "tradeId": "card_9f2a...",',
            '  "amount": "$100",',
            '  "network": "Visa / Mastercard",',
            '  "status": "delivered"',
            '}'
        ], p)
    elif kind=='result':
        for i in range(24):
            ang=i/24*math.tau+global_frame*.04
            x=W//2+math.cos(ang)*(280+40*math.sin(global_frame*.05))
            y=735+math.sin(ang)*105
            d.text((x,y), str((global_frame+i*7)%100).zfill(2), font=font(FONT_MONO,34), fill=BLUE+(80,), anchor="mm")
        d.text((W//2,735), "$100", font=font(FONT_HEAVY,150), fill=GREEN+(255,), anchor="mm", stroke_width=3, stroke_fill=(0,0,0,220))
    elif kind=='end':
        draw_chip(d, 640, 710, 640, 76, "BUILT WITH TEETH. 🌑")
    im.alpha_composite(overlay)
    # vignette
    vig=Image.new("L", (W,H), 0)
    vd=ImageDraw.Draw(vig)
    vd.ellipse((-250,-180,W+250,H+250), fill=210)
    vig=Image.eval(vig, lambda px: 255-px)
    vlayer=Image.new("RGBA", (W,H), (0,0,0,0))
    vlayer.putalpha(vig.point(lambda px: int(px*0.65)))
    im.alpha_composite(vlayer)
    return im.convert("RGB")

# synth backing audio: dark pulse + ticks
wav_path = OUT / "cards-demo-beat.wav"
duration=sum(s['dur'] for s in slides)
sr=44100
with wave.open(str(wav_path),'w') as wv:
    wv.setnchannels(1); wv.setsampwidth(2); wv.setframerate(sr)
    n=int(duration*sr)
    for i in range(n):
        t=i/sr
        beat=(t*2)%1
        kick=math.sin(2*math.pi*58*t)*math.exp(-beat*16) if beat<0.18 else 0
        bass=0.18*math.sin(2*math.pi*44*t)
        hat=(random.random()*2-1)*0.05 if (t*8)%1 < 0.05 else 0
        riser=0.10*math.sin(2*math.pi*(180+80*t)*t)*(t/duration)
        val=max(-0.95,min(0.95,kick*0.55+bass+riser+hat))
        wv.writeframes(struct.pack('<h', int(val*30000)))

total_frames=int(duration*FPS)
frame_idx=0
for si,slide in enumerate(slides):
    count=int(slide['dur']*FPS)
    for j in range(count):
        lt=j/max(1,count-1)
        im=frame_for(slide, lt, frame_idx, total_frames)
        im.save(FRAMES / f"frame_{frame_idx:05d}.jpg", quality=92)
        frame_idx+=1

video_path = OUT / "darksol-cards-demo.mp4"
cmd=["ffmpeg","-y","-framerate",str(FPS),"-i",str(FRAMES/"frame_%05d.jpg"),"-i",str(wav_path),"-c:v","libx264","-pix_fmt","yuv420p","-r",str(FPS),"-c:a","aac","-b:a","160k","-shortest",str(video_path)]
subprocess.run(cmd, check=True)
print(video_path)
