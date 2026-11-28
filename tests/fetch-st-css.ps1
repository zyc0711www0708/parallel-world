# 下载酒馆自己的样式文件，供 tests/mech-frame.html 与 tests/locate-*.html 复现用。
#
# 为什么要这一步：手机酒馆里悬浮球会跑到屏幕外，根因藏在酒馆自己的 CSS 里
# （html 有 translateZ(0)，手机端 body 又是 position:fixed，导致 fixed 元素的
# 包含块高度塌成 0）。不加载酒馆真实样式就复现不出来。
#
# 用法：在扩展根目录执行  powershell -ExecutionPolicy Bypass -File tests/fetch-st-css.ps1

$ErrorActionPreference = 'Stop'
$base = 'https://raw.githubusercontent.com/SillyTavern/SillyTavern/release/public'
$dest = Join-Path $PSScriptRoot 'st-css'
New-Item -ItemType Directory -Path $dest -Force | Out-Null

$files = @('style.css', 'mobile-styles.css', 'st-tailwind.css')
foreach ($f in $files) {
    $out = Join-Path $dest $f
    try {
        Invoke-WebRequest -Uri "$base/$f" -OutFile $out -UseBasicParsing -TimeoutSec 40
        $len = (Get-Item $out).Length
        "ok   $f  $len 字节"
    } catch {
        "fail $f  $($_.Exception.Message)"
    }
}

"`n下载完成。然后起本地服务器验证："
"  python -m http.server 8793 --bind 127.0.0.1 --directory <扩展根目录>"
"  浏览器打开 http://127.0.0.1:8793/tests/mech-frame.html      # 定位机制对照"
"  浏览器打开 http://127.0.0.1:8793/tests/locate-frame.html    # 真扩展代码 + 真样式，量悬浮球是否在视口内"
