[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$WorkerPath = Join-Path $RepoRoot "src\worker.tsx"
$MigrationPath = Join-Path $RepoRoot "migrations\0001_events.sql"
$AppPath = Join-Path $RepoRoot "public\app.js"
$ProfilePath = Join-Path $RepoRoot "public\profile.js"
$ServiceWorkerPath = Join-Path $RepoRoot "public\sw.js"
$StylesPath = Join-Path $RepoRoot "public\styles.css"
$PublicDirectory = Join-Path $RepoRoot "public"

$RequiredFiles = @(
    ".github\workflows\ci.yml",
    ".dev.vars.example",
    "DECISIONS.md",
    "EXPERIMENT.md",
    "METRICS.md",
    "PRIVACY.md",
    "README.md",
    "SECURITY.md",
    "STACK.md",
    "ops\product-metrics.ps1",
    "ops\product-metrics.sql",
    "ops\submit-indexnow.ps1",
    "public\app.js",
    "public\favicon.svg",
    "public\manifest.webmanifest",
    "public\profile.js",
    "public\styles.css",
    "public\og.svg",
    "public\robots.txt",
    "public\sitemap.xml",
    "public\sw.js"
)
foreach ($RelativePath in $RequiredFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $RepoRoot $RelativePath))) {
        throw "Missing required release file: $RelativePath"
    }
}

$Worker = Get-Content -Raw -LiteralPath $WorkerPath
$Migration = Get-Content -Raw -LiteralPath $MigrationPath
$App = Get-Content -Raw -LiteralPath $AppPath
$Profile = Get-Content -Raw -LiteralPath $ProfilePath
$ServiceWorker = Get-Content -Raw -LiteralPath $ServiceWorkerPath
$Styles = Get-Content -Raw -LiteralPath $StylesPath
$ProductSurface = @($Worker, $App, $Profile) -join "`n"

foreach ($VisualClass in @(
    'class="studio-scene"',
    'class="profile-card"',
    'class="door-card work"',
    'class="door-card shop"',
    'class="door-card live"',
    'class="door-card note"',
    'class="profile-preview theme-studio"',
    'class="public-card"'
)) {
    if (-not $Worker.Contains($VisualClass)) {
        throw "Missing product visual: $VisualClass"
    }
}
if ($ProductSurface -match '(?i)public validation|success criteria|experiment|仮説|成功条件|市場スコア|移行候補|収益性') {
    throw "Research copy must not appear on the product surface"
}
if ($Styles -match '(?s)h1\s*\{[^}]*font-size:\s*(?:[4-9]\d|[1-9]\d{2})px' -or
    -not $Styles.Contains("clamp(1.75rem, 3.2vw, 2rem)")) {
    throw "Primary heading must remain at or below 32px"
}
if ($ProductSurface -match '(?i)innerHTML|eval\(|new Function') {
    throw "User content must not be interpreted as markup or code"
}
if ($ProductSurface -match 'fetch\(\s*["'']https?://') {
    throw "Browser scripts must not call third-party endpoints"
}
if (-not $App.Contains('fetch("/api/events"') -or
    -not $App.Contains('fetch(`/api/profiles/${slug}`') -or
    -not $Profile.Contains('fetch(`/api/profiles/${root.dataset.slug}/report`')) {
    throw "Expected same-origin profile, event, and report requests"
}
if (-not $Worker.Contains('const slugPattern = /^[A-Za-z0-9_-]{12}$/') -or
    -not $Worker.Contains('const capabilityPattern = /^[A-Za-z0-9_-]{43}$/') -or
    -not $Worker.Contains("randomBase64Url(32)") -or
    -not $Worker.Contains("crypto.subtle.digest")) {
    throw "Expected random public slugs and hashed 256-bit edit capabilities"
}
if (-not $Worker.Contains('url.protocol === "https:"') -or
    -not $Worker.Contains("!url.username") -or
    -not $Worker.Contains('hostname !== "localhost"') -or
    -not $Worker.Contains('!hostname.endsWith(".local")') -or
    -not $Worker.Contains("!hostname.includes")) {
    throw "Expected strict HTTPS and local-network URL boundaries"
}
if (-not $Worker.Contains("profile.links.length > 12") -or
    -not $Worker.Contains("value.length > 240") -or
    -not $Worker.Contains("parseJson(c.req.raw, 8192)") -or
    -not $Worker.Contains("createdToday") -or
    -not $Worker.Contains(">= 3")) {
    throw "Expected bounded profile content and daily creation limit"
}
if (-not $Worker.Contains('c.header("X-Robots-Tag", "noindex, nofollow")') -or
    -not $Worker.Contains('noindex') -or
    $Worker.Contains('app.get("/api/profiles"')) {
    throw "Expected noindex profiles and no public directory endpoint"
}
if (-not $Worker.Contains("COUNT(DISTINCT session_id)") -or
    -not $Worker.Contains("reports?.count ?? 0") -or
    -not $Worker.Contains("DELETE FROM profile_reports WHERE profile_id = ?") -or
    -not $Worker.Contains('request.headers.get("cf-connecting-ip")') -or
    -not $Worker.Contains("crypto.subtle.sign") -or
    -not $Worker.Contains("c.env.REPORT_HASH_KEY") -or
    -not $Worker.Contains("status = 'hidden'") -or
    -not $Worker.Contains("hiddenProfileLifetime")) {
    throw "Expected independent reporting, safe reactivation, and hidden-profile expiry"
}
if ($Worker -match 'style=\{' -or
    $Worker -match "'unsafe-inline'" -or
    -not $Worker.Contains("styleSrc: [""'self'""]")) {
    throw "Expected a strict style CSP without inline styles"
}
if (-not $ServiceWorker.Contains('const cacheName = "iriguchi-cho-v1"') -or
    -not $ServiceWorker.Contains('"/profile.js"') -or
    -not $ServiceWorker.Contains("cacheablePaths.has(url.pathname)") -or
    $ServiceWorker.Contains('"/p/"') -or
    $ServiceWorker.Contains('"/edit/"')) {
    throw "Expected a bounded cache that excludes public profiles and edit pages"
}
if (-not $Worker.Contains("45 * 86400") -or
    -not $Worker.Contains("DELETE FROM product_events WHERE created_at <= ?") -or
    -not $Worker.Contains("30 * 86400")) {
    throw "Expected bounded telemetry and hidden-profile retention"
}
foreach ($Table in @("profiles", "profile_reports", "product_events")) {
    if (-not $Migration.Contains("CREATE TABLE $Table")) {
        throw "Database contract is missing: $Table"
    }
}
foreach ($EventName in @(
    "visited",
    "profile_created",
    "profile_updated",
    "profile_opened",
    "outbound_opened",
    "profile_reported",
    "profile_deleted",
    "returned"
)) {
    if (-not $Migration.Contains("'$EventName'") -or -not $Worker.Contains("""$EventName""")) {
        throw "Event contract is missing: $EventName"
    }
}
if (-not $Migration.Contains("is_qa") -or
    -not $Migration.Contains("CHECK(name IN") -or
    -not $Migration.Contains("UNIQUE(profile_id, session_id)") -or
    -not $Migration.Contains("UNIQUE(profile_id, reporter_hash)") -or
    -not $Worker.Contains('Object.keys(value).sort()')) {
    throw "Expected allowlisted exact-shape events, independent browser/network reports, and a QA boundary"
}
if ($Worker -match '(?i)better-auth|betterAuth') {
    throw "Account authentication is not needed for this capability-based release"
}
if (-not $Worker.Contains("camera=(), geolocation=(), microphone=(), payment=()") -or
    $ProductSurface -match 'navigator\.geolocation|getCurrentPosition|watchPosition|Notification\.requestPermission|getUserMedia') {
    throw "The release must not request sensitive permissions"
}
if (-not $Styles.Contains("@media print")) {
    throw "Expected a readable print layout"
}

$OgPath = Join-Path $PublicDirectory "og.svg"
if ((Get-Item -LiteralPath $OgPath).Length -lt 2500) {
    throw "Expected a product-specific OG SVG larger than 2.5 KB"
}

$KeyFiles = @(
    Get-ChildItem -LiteralPath $PublicDirectory -File |
        Where-Object { $_.Name -match "^[a-zA-Z0-9-]{8,128}\.txt$" }
)
if ($KeyFiles.Count -ne 1) {
    throw "Expected exactly one generated IndexNow key file, found $($KeyFiles.Count)"
}
$Key = (Get-Content -Raw -LiteralPath $KeyFiles[0].FullName).Trim()
if ($Key -ne $KeyFiles[0].BaseName) {
    throw "IndexNow key file name and content do not match"
}

Write-Output "Product release contract is satisfied"
