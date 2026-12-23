# 打包成單檔：python3 build.py
import re, pathlib
d = pathlib.Path(__file__).parent
s = (d / 'index.html').read_text()
s = re.sub(r'<link rel="stylesheet" href="([^"]+)">', lambda m: '<style>' + (d / m[1]).read_text() + '</style>', s)
s = re.sub(r'<script src="([^"]+)"></script>', lambda m: '<script>\n' + (d / m[1]).read_text() + '</script>', s)
(d / 'M9樣稿.html').write_text(s)
