# One private stdin line per JPEG. Return only ordered data on stdout.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$ocrType = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$resultType = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
$decoderType = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$bitmapType = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1

function Wait-WinRT($operation, $type) {
    $asTask.MakeGenericMethod($type).Invoke($null, @($operation)).GetAwaiter().GetResult()
}

function Find-Recognizer($prefix) {
    foreach ($language in $ocrType::AvailableRecognizerLanguages) {
        if ($language.LanguageTag -eq $prefix -or $language.LanguageTag.StartsWith($prefix + '-', [StringComparison]::OrdinalIgnoreCase)) {
            return $ocrType::TryCreateFromLanguage($language)
        }
    }
}

$requested = [Console]::ReadLine()
$english = Find-Recognizer 'en'
if ($requested -eq 'auto') {
    $primary = Find-Recognizer 'zh-Hans'
    if (!$primary) { $primary = $english }
    if (!$primary) { $primary = $ocrType::TryCreateFromUserProfileLanguages() }
} elseif ($requested -eq 'zh') {
    $primary = Find-Recognizer 'zh-Hans'
    if (!$primary) { $primary = Find-Recognizer 'zh' }
} else {
    $primary = Find-Recognizer $requested
}
if (!$primary) { exit 3 }

function Read-Frame($bitmap) {
    $engine = $primary
    $result = Wait-WinRT ($engine.RecognizeAsync($bitmap)) $resultType
    # Pick a single reading. Never concatenate competing transcriptions.
    $han = [regex]::Matches($result.Text, '[\u3400-\u9fff]').Count
    $latin = [regex]::Matches($result.Text, '[a-zA-Z]').Count
    if ($requested -eq 'auto' -and $english -and $primary -ne $english -and
        ($han -eq 0 -or ($han * 4 -lt $latin -and
         $result.Text -notmatch '[\u3400-\u9fff](?:\s*[\u3400-\u9fff]){2}'))) {
        $alternate = Wait-WinRT ($english.RecognizeAsync($bitmap)) $resultType
        if ($alternate.Text.Trim()) { $result = $alternate; $engine = $english }
    }

    if ($result.Lines.Count -gt 512 -or $result.Text.Length -gt 32768) {
        throw 'Too much text'
    }
    $lines = @(
        foreach ($line in $result.Lines) {
            $left = $bitmap.PixelWidth
            $top = $bitmap.PixelHeight
            $right = $bottom = 0
            foreach ($word in $line.Words) {
                $rect = $word.BoundingRect
                $left = [Math]::Min([double]$left, $rect.X)
                $top = [Math]::Min([double]$top, $rect.Y)
                $right = [Math]::Max([double]$right, $rect.X + $rect.Width)
                $bottom = [Math]::Max([double]$bottom, $rect.Y + $rect.Height)
            }
            @{text=$line.Text; box=@(
                ($left / $bitmap.PixelWidth), ($top / $bitmap.PixelHeight),
                (($right - $left) / $bitmap.PixelWidth), (($bottom - $top) / $bitmap.PixelHeight)
            )}
        }
    )
    @{language=$engine.RecognizerLanguage.LanguageTag; lines=$lines}
}

function Read-Region($decoder, $scale, $part) {
    $bitmap = $null
    try {
        $transform = [Windows.Graphics.Imaging.BitmapTransform, Windows.Graphics.Imaging, ContentType=WindowsRuntime]::new()
        $transform.ScaledWidth = $decoder.PixelWidth * $scale
        $transform.ScaledHeight = $decoder.PixelHeight * $scale
        $transform.InterpolationMode = 'Cubic'
        if ($part -ne 'full') {
            # WinRT applies Bounds after scaling. Return the actual crop for
            # translating line positions back to the full image.
            $bounds = [Windows.Graphics.Imaging.BitmapBounds, Windows.Graphics.Imaging, ContentType=WindowsRuntime]::new()
            $bounds.Width = $transform.ScaledWidth
            $bounds.Height = $transform.ScaledHeight / 4
            if ($part -eq 'bottom') { $bounds.Y = $transform.ScaledHeight - $bounds.Height }
            $transform.Bounds = $bounds
        }
        $bitmap = Wait-WinRT ($decoder.GetSoftwareBitmapAsync('Bgra8', 'Ignore', $transform,
            'IgnoreExifOrientation', 'DoNotColorManage')) $bitmapType
        $reading = Read-Frame $bitmap
        if ($part -ne 'full') {
            foreach ($line in $reading.lines) {
                $line.box[1] = ($bounds.Y + $line.box[1] * $bounds.Height) / $transform.ScaledHeight
                $line.box[3] *= $bounds.Height / $transform.ScaledHeight
            }
        }
        return $reading
    } finally {
        if ($bitmap) { $bitmap.Dispose() }
    }
}

function Read-Page($decoder) {
    $edge = [Math]::Max($decoder.PixelWidth, $decoder.PixelHeight)
    if ($edge -gt $ocrType::MaxImageDimension) { throw 'Image too large' }
    $scale = if ($edge -le 1280 -and $edge * 2 -le $ocrType::MaxImageDimension) { 2 } else { 1 }
    $page = Read-Region $decoder $scale 'full'
    if ($decoder.PixelHeight -lt 2 * $decoder.PixelWidth) { return $page }

    # Busy backgrounds can suppress text outside the busy area. Retry both
    # margins on sparse pages, or just a small-print footer with uneven rows.
    $parts = @()
    if ($page.lines.Count -le 1) {
        $parts = @('top', 'bottom')
    } elseif ($scale -eq 1) {
        $footer = @($page.lines | Where-Object { $_.box[1] -ge 0.75 -and $_.box[3] -lt 0.02 })
        if ($footer.Count -ge 3) {
            $widths = $footer | ForEach-Object { $_.box[2] } | Measure-Object -Minimum -Maximum
            if ($widths.Minimum -lt 0.9 * $widths.Maximum) { $parts = @('bottom') }
        }
    }
    $regions = @(
        foreach ($part in $parts) {
            try { Read-Region $decoder 2 $part }
            catch { $page.retryFailed = $true }
        }
    )
    if ($regions.Count) { $page.regions = $regions }
    return $page
}

while ($null -ne ($data = [Console]::ReadLine())) {
    $stream = $memory = $null
    try {
        $memory = [IO.MemoryStream]::new([Convert]::FromBase64String($data))
        $stream = [IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory)
        $decoder = Wait-WinRT ($decoderType::CreateAsync($stream)) $decoderType
        [Console]::WriteLine(((Read-Page $decoder) | ConvertTo-Json -Compress -Depth 7))
    } catch {
        [Console]::WriteLine('null')
    } finally {
        if ($stream) { $stream.Dispose() }
        if ($memory) { $memory.Dispose() }
    }
}
