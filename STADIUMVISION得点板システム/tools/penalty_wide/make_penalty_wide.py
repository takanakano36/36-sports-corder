# ==========================================================================
# 反則カードの横長版（1500x420）を作る
#   元の penalties/ の画像（1920x1080）から審判のイラストを切り出し、
#   penalties.json の文字と合わせて、HTML → Edge（ヘッドレス）で PNG にする。
#   出力先：penalties/wide/（元と同じファイル名）。元の画像は変更しない。
#   使い方：python -I tools/penalty_wide/make_penalty_wide.py
# 失敗（元画像が無い・Edgeが動かない・大きさが違う）のときは、止めて理由を表示する。
# ==========================================================================
import html, json, os, re, subprocess, sys, tempfile
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SRC_DIR = ROOT / "penalties"
OUT_DIR = SRC_DIR / "wide"
HERE = Path(__file__).resolve().parent
EDGE_CANDIDATES = [r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                   r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"]
REF_BOX = (170, 190, 650, 940)   # 元の画像の中の審判のイラスト（左側）の範囲

def fail(msg):
    print(f"[エラー] {msg}", file=sys.stderr)
    sys.exit(1)

edge = next((p for p in EDGE_CANDIDATES if os.path.exists(p)), None)
if not edge:
    fail("Microsoft Edge が見つかりません")
data = json.loads((HERE / "penalties.json").read_text(encoding="utf-8"))["items"]
template = (HERE / "template.html").read_text(encoding="utf-8")
OUT_DIR.mkdir(exist_ok=True)
tmp = Path(tempfile.mkdtemp(prefix="penwide_", dir=HERE))   # 作業用（終わったら消す）

try:
    for it in data:
        prefix = f"{it['no']:02d}_"
        hits = [f for f in SRC_DIR.iterdir() if f.is_file() and f.name.startswith(prefix) and f.suffix.lower() == ".png"]
        if len(hits) != 1:
            fail(f"元の反則画像が1枚に決まりません（{prefix}* : {len(hits)}件）")
        src = hits[0]
        ref = tmp / f"ref{it['no']:02d}.png"
        with Image.open(src) as srcimg:
            if srcimg.size != (1920, 1080):
                fail(f"{src.name}：元の画像が 1920x1080 ではありません（{srcimg.size}）。審判の切り出し位置が合いません")
            srcimg.convert("RGB").crop(REF_BOX).save(ref)
        items_html = "".join(f"<span>{html.escape(x)}</span>" for x in it["pen"])
        page = (template.replace("__LEVEL__", it["level"]).replace("__REF__", ref.name)
                .replace("__EN__", html.escape(it["en"])).replace("__JP__", html.escape(it["jp"]))
                .replace("__DESC__", html.escape(it["desc"])).replace("__ITEMS__", items_html)
                .replace("__MULTI__", "multi" if len(it["pen"]) > 1 else ""))
        page_path = tmp / f"p{it['no']:02d}.html"
        page_path.write_text(page, encoding="utf-8")
        out = OUT_DIR / src.name
        if out.exists():
            out.unlink()   # 古い画像が残っていて、作れていないのに「作成」と見えるのを防ぐ
        cmd = [edge, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
               "--window-size=1500,420", "--virtual-time-budget=3000", f"--screenshot={out}",
               "--user-data-dir=" + str(tmp / "profile"), page_path.as_uri()]
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60)
        if r.returncode != 0 or not out.exists():
            fail(f"{src.name}：画像にできませんでした（{r.stderr.strip()[:300]}）")
        with Image.open(out) as outimg:
            size = outimg.size
        if size != (1500, 420):
            fail(f"{out.name}：大きさが 1500x420 になっていません（{size}）")
        # 文字が枠からはみ出していないか（ページ側が目印を付ける）を、画面の内容を取り出して確かめる
        dom = subprocess.run([edge, "--headless=new", "--disable-gpu", "--virtual-time-budget=3000", "--dump-dom",
                              "--user-data-dir=" + str(tmp / "profile"), page_path.as_uri()],
                             capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60)
        if "<title>ready</title>" not in dom.stdout:
            fail(f"{src.name}：ページの組み立てが終わりませんでした（書体や文字の読み込み失敗の可能性）")
        if re.search(r"<body[^>]*data-overflow", dom.stdout):   # <body> の属性だけを見る（スクリプトの文章の中の同じ語は無視）
            fail(f"{src.name}：文字が枠からはみ出しています（penalties.json の文字を短くするか、template.html を直してください）")
        print(f"作成: {out.name}  {size}")
finally:
    import shutil
    def _warn(func, path, exc_info):
        print(f"[注意] 作業用フォルダを消せませんでした（手で消して大丈夫です）: {path}", file=sys.stderr)
    shutil.rmtree(tmp, onerror=_warn)
print(f"完了: {len(data)}枚 → {OUT_DIR}")
