/** @jsxImportSource hono/jsx */
import { Hono } from "hono";
import { html } from "hono/html";
import { jsxRenderer } from "hono/jsx-renderer";
import type { Child } from "hono/jsx";
import { secureHeaders } from "hono/secure-headers";

export type Bindings = {
  ASSETS: Fetcher;
  DB: D1Database;
  REPORT_HASH_KEY?: string;
};

type Variables = {
  requestId: string;
};

type LinkKind = "contact" | "other" | "shop" | "social" | "video" | "work";

type ProfileLink = {
  kind: LinkKind;
  label: string;
  url: string;
};

type ProfileInput = {
  bio: string;
  displayName: string;
  links: ProfileLink[];
  theme: "forest" | "night" | "paper" | "studio";
};

type ProfileRow = {
  id: string;
  payload: string;
  report_count: number;
  slug: string;
  status: "active" | "hidden";
  updated_at: number;
};

const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
const canonicalOrigin = "https://iriguchi-cho.yhay81.com";
const eventLifetime = 45 * 86400;
const hiddenProfileLifetime = 30 * 86400;
const eventNames = new Set([
  "visited",
  "profile_created",
  "profile_updated",
  "profile_opened",
  "outbound_opened",
  "profile_reported",
  "profile_deleted",
  "returned",
]);
const browserEventNames = new Set(["visited", "profile_opened", "outbound_opened", "returned"]);
const linkKinds = new Set<LinkKind>(["contact", "other", "shop", "social", "video", "work"]);
const reportReasons = new Set(["harmful", "impersonation", "other", "spam"]);
const themes = new Set(["forest", "night", "paper", "studio"]);
const sessionPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const uuidPattern = sessionPattern;
const slugPattern = /^[A-Za-z0-9_-]{12}$/;
const capabilityPattern = /^[A-Za-z0-9_-]{43}$/;
const requestIdPattern = /^[0-9a-f-]{36}$/i;
const exactProfileKeys = ["bio", "displayName", "links", "theme"];
const exactLinkKeys = ["kind", "label", "url"];

const nowSeconds = () => Math.floor(Date.now() / 1000);
const day = () => new Date().toISOString().slice(0, 10);

const containsControlCharacter = (value: string) =>
  Array.from(value).some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 32 || code === 127;
  });

const singleLine = (value: unknown, minimum: number, maximum: number) =>
  typeof value === "string" &&
  value === value.trim() &&
  value.length >= minimum &&
  value.length <= maximum &&
  !containsControlCharacter(value);

const plainBio = (value: unknown) => {
  if (typeof value !== "string" || value !== value.trim() || value.length > 240) return false;
  if (containsControlCharacter(value.replaceAll("\n", ""))) return false;
  return !/(?:https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b0\d{1,4}-?\d{2,4}-?\d{3,4}\b)/iu.test(
    value,
  );
};

const validHttpsUrl = (value: unknown) => {
  if (typeof value !== "string" || value.length > 500) return false;
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      (!url.port || url.port === "443") &&
      hostname.length <= 253 &&
      hostname !== "localhost" &&
      hostname !== "0.0.0.0" &&
      hostname !== "::1" &&
      !hostname.endsWith(".local") &&
      !hostname.endsWith(".internal") &&
      !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) &&
      !hostname.includes(":")
    );
  } catch {
    return false;
  }
};

const isExactObject = (value: unknown, keys: string[]) =>
  Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join("|") === [...keys].sort().join("|"),
  );

const validProfileInput = (value: unknown): value is ProfileInput => {
  if (!isExactObject(value, exactProfileKeys)) return false;
  const profile = value as Partial<ProfileInput>;
  if (
    !singleLine(profile.displayName, 1, 80) ||
    !plainBio(profile.bio) ||
    !themes.has(String(profile.theme)) ||
    !Array.isArray(profile.links) ||
    profile.links.length < 1 ||
    profile.links.length > 12
  ) {
    return false;
  }
  return profile.links.every(
    (link) =>
      isExactObject(link, exactLinkKeys) &&
      linkKinds.has(link.kind) &&
      singleLine(link.label, 1, 40) &&
      !/(?:https?:\/\/|www\.|@)/iu.test(link.label) &&
      validHttpsUrl(link.url),
  );
};

const parseJson = async (request: Request, maximum: number): Promise<unknown> => {
  const raw = await request.text();
  if (new TextEncoder().encode(raw).byteLength > maximum) throw new Error("body_too_large");
  return JSON.parse(raw);
};

const validRequestBoundary = (request: Request, maximum: number) => {
  const origin = request.headers.get("origin");
  const requestOrigin = new URL(request.url).origin;
  const contentType = request.headers.get("content-type") ?? "";
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  return (
    (!origin || origin === requestOrigin) &&
    contentType.toLowerCase().startsWith("application/json") &&
    Number.isFinite(contentLength) &&
    contentLength <= maximum
  );
};

const randomBase64Url = (bytes: number) => {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  let binary = "";
  for (const value of data) binary += String.fromCharCode(value);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};

const sha256 = async (value: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const reportFingerprint = async (
  request: Request,
  secret: string | undefined,
  profileId: string,
  sessionId: string,
) => {
  if (!secret || secret.length < 32) return "";
  const hostname = new URL(request.url).hostname;
  const network =
    request.headers.get("cf-connecting-ip")?.trim() ||
    (hostname === "localhost" || hostname === "127.0.0.1" ? `local:${sessionId}` : "");
  if (!network || network.length > 64) return "";
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { hash: "SHA-256", name: "HMAC" },
    false,
    ["sign"],
  );
  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${profileId}\u0000${network}`),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const sessionFrom = (request: Request) => {
  const session = request.headers.get("x-iriguchi-cho-session") ?? "";
  return sessionPattern.test(session) ? session.toLowerCase() : "";
};

const qaFrom = (request: Request) => (request.headers.get("x-iriguchi-cho-qa") === "1" ? 1 : 0);

const insertEvent = async (
  database: D1Database,
  name: string,
  sessionId: string,
  profileId: string,
  isQa: number,
) =>
  database
    .prepare(
      `INSERT INTO product_events (name, session_id, profile_id, day, created_at, is_qa)
       VALUES (?, ?, NULLIF(?, ''), ?, ?, ?)`,
    )
    .bind(name, sessionId, profileId, day(), nowSeconds(), isQa)
    .run();

const findProfile = async (database: D1Database, slug: string) =>
  database
    .prepare(
      `SELECT id, slug, payload, status, report_count, updated_at
       FROM profiles WHERE slug = ?`,
    )
    .bind(slug)
    .first<ProfileRow>();

const authorizedProfile = async (request: Request, database: D1Database, slug: string) => {
  const capability = request.headers.get("x-iriguchi-cho-capability") ?? "";
  if (!capabilityPattern.test(capability)) return null;
  const hash = await sha256(capability);
  return database
    .prepare(
      `SELECT id, slug, payload, status, report_count, updated_at
       FROM profiles WHERE slug = ? AND capability_hash = ?`,
    )
    .bind(slug, hash)
    .first<ProfileRow>();
};

const Logo = () => (
  <span class="logo-mark" aria-hidden="true">
    <i></i>
    <i></i>
    <i></i>
  </span>
);

const StudioScene = () => (
  <div
    class="studio-scene"
    aria-label="プロフィールカードから作品、通販、配信、連絡先の入口へ線が伸びる"
  >
    <span class="studio-lamp"></span>
    <span class="profile-card">
      <i class="avatar-shape"></i>
      <i class="name-line"></i>
      <i class="bio-line"></i>
      <i class="bio-line short"></i>
    </span>
    <span class="route-line r1"></span>
    <span class="route-line r2"></span>
    <span class="route-line r3"></span>
    <span class="route-line r4"></span>
    <span class="door-card work">
      <b>WORK</b>
      <i></i>
    </span>
    <span class="door-card shop">
      <b>SHOP</b>
      <i></i>
    </span>
    <span class="door-card live">
      <b>LIVE</b>
      <i></i>
    </span>
    <span class="door-card note">
      <b>NOTE</b>
      <i></i>
    </span>
    <span class="studio-floor"></span>
  </div>
);

const Layout = (props: {
  children: Child;
  description: string;
  noindex?: boolean;
  path?: string;
  title: string;
}) => {
  const url = `${canonicalOrigin}${props.path ?? "/"}`;
  return (
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta content="width=device-width, initial-scale=1" name="viewport" />
        <meta content="#f3eee4" name="theme-color" />
        <meta content={props.description} name="description" />
        {props.noindex && <meta content="noindex,nofollow" name="robots" />}
        <meta content="website" property="og:type" />
        <meta content={props.title} property="og:title" />
        <meta content={props.description} property="og:description" />
        <meta content={`${canonicalOrigin}/og.svg`} property="og:image" />
        <meta
          content="プロフィールカードから作品、通販、配信、連絡先の小さな扉へ線が伸びる入口帖"
          property="og:image:alt"
        />
        <meta content={url} property="og:url" />
        <meta content="入口帖" property="og:site_name" />
        <meta content="summary_large_image" name="twitter:card" />
        <link href={url} rel="canonical" />
        <link href="/favicon.svg" rel="icon" type="image/svg+xml" />
        <link href="/manifest.webmanifest" rel="manifest" />
        <link href="/styles.css" rel="stylesheet" />
        <title>{props.title}</title>
      </head>
      <body>
        <a class="skip-link" href="#main">
          本文へ移動
        </a>
        <header class="site-header">
          <a class="brand" href="/" aria-label="入口帖 ホーム">
            <Logo />
            <span>入口帖</span>
          </a>
          <nav aria-label="ページ">
            <a href="/guide">使い方</a>
            <a href="/privacy">安全と保存</a>
          </nav>
        </header>
        {props.children}
        <footer>
          <a class="footer-brand" href="/">
            <Logo />
            <span>入口帖</span>
          </a>
          <p>活動の入口を、一枚に。</p>
          <nav aria-label="フッター">
            <a href="/guide">使い方</a>
            <a href="/privacy">安全と保存</a>
            <a href="https://github.com/yhay81/iriguchi-cho">GitHub</a>
          </nav>
        </footer>
      </body>
    </html>
  );
};

const LinkFields = () => (
  <div class="link-editor" data-link-editor>
    <div class="link-rows" data-link-rows></div>
    <button class="quiet-button small" data-action="add-link" type="button">
      ＋ 入口を増やす
    </button>
    <small>作品・通販・SNSなど、HTTPSのリンクを12件まで。</small>
  </div>
);

const ProfileForm = (props: { submitLabel: string }) => (
  <form class="profile-form" data-profile-form>
    <div class="form-grid">
      <label>
        <span>表示名</span>
        <input autocomplete="nickname" maxLength={80} name="displayName" required />
      </label>
      <label>
        <span>雰囲気</span>
        <select name="theme">
          <option value="studio">スタジオ</option>
          <option value="paper">紙とインク</option>
          <option value="forest">森の標識</option>
          <option value="night">夜のネオン</option>
        </select>
      </label>
      <label class="span-two">
        <span>自己紹介</span>
        <textarea
          maxLength={240}
          name="bio"
          placeholder="何を作り、どこで活動しているか。連絡先やURLは下の入口へ。"
          rows={4}
        ></textarea>
      </label>
      <div class="span-two">
        <span class="field-label">入口</span>
        <LinkFields />
      </div>
    </div>
    <p class="form-state" data-form-state aria-live="polite"></p>
    <div class="form-actions">
      <button class="primary-button" type="submit">
        {props.submitLabel}
      </button>
    </div>
  </form>
);

const Preview = () => (
  <article class="profile-preview theme-studio" data-preview>
    <div class="preview-avatar" data-preview-avatar aria-hidden="true">
      入
    </div>
    <p class="preview-kicker">CREATOR ENTRANCE</p>
    <h2 data-preview-name>あなたの名前</h2>
    <p class="preview-bio" data-preview-bio>
      活動の紹介がここに入ります。
    </p>
    <div class="preview-links" data-preview-links>
      <span>WORK</span>
      <span>SHOP</span>
      <span>SOCIAL</span>
    </div>
  </article>
);

const Home = () => (
  <Layout
    description="作品、通販、SNS、配信、仕事依頼先を、広告や外部APIなしの一枚にまとめる公開プロフィール。"
    title="入口帖｜活動の入口を、一枚に"
  >
    <main id="main">
      <section class="hero">
        <div class="hero-copy">
          <p class="eyebrow">CREATOR PROFILE</p>
          <h1>活動の入口を、一枚に。</h1>
          <p>
            作品、通販、SNS、配信、仕事の相談先。散らばった活動を、小さな扉として見渡せる一枚にします。
          </p>
          <a class="primary-button" href="#make">
            一枚つくる
          </a>
          <ul class="trust-row" aria-label="特徴">
            <li>
              <span></span>登録・広告なし
            </li>
            <li>
              <span></span>外部APIなし
            </li>
            <li>
              <span></span>編集鍵は自分だけ
            </li>
          </ul>
        </div>
        <StudioScene />
      </section>

      <section class="maker" id="make">
        <header class="maker-heading">
          <div>
            <p class="section-kicker">MAKE YOUR ENTRANCE</p>
            <h2>入口を並べる</h2>
            <p>画像や埋め込みは使いません。表示名、短い紹介、必要なリンクだけで軽く作れます。</p>
          </div>
          <div class="key-illustration" aria-hidden="true">
            <i></i>
            <span>EDIT KEY</span>
          </div>
        </header>
        <div class="maker-grid">
          <ProfileForm submitLabel="公開URLをつくる" />
          <Preview />
        </div>
      </section>
    </main>

    <dialog class="result-dialog" data-result-dialog>
      <div class="result-key" aria-hidden="true">
        <i></i>
      </div>
      <p class="section-kicker">YOUR ENTRANCE IS READY</p>
      <h2>入口ができました</h2>
      <p>公開URLは紹介に使えます。編集URLは鍵を含むため、自分だけでブックマークしてください。</p>
      <label>
        <span>公開URL</span>
        <div class="copy-row">
          <input data-public-url readonly />
          <button data-copy="public" type="button">
            コピー
          </button>
        </div>
      </label>
      <label class="secret-url">
        <span>編集URL</span>
        <div class="copy-row">
          <input data-edit-url readonly />
          <button data-copy="edit" type="button">
            コピー
          </button>
        </div>
      </label>
      <p class="key-warning">編集URLを失くすと復元できません。入口帖は編集鍵を保存しません。</p>
      <div class="result-actions">
        <a class="quiet-button" data-open-profile target="_blank" rel="noopener noreferrer">
          公開ページを見る
        </a>
        <a class="primary-button" data-open-editor>
          編集画面を開く
        </a>
      </div>
    </dialog>
    <script src="/app.js" type="module"></script>
  </Layout>
);

const EditPage = (props: { slug: string }) => (
  <Layout
    description="入口帖の公開プロフィールを編集します。"
    noindex
    path={`/edit/${props.slug}`}
    title="入口を編集｜入口帖"
  >
    <main class="edit-page" data-editor-root data-slug={props.slug} id="main">
      <header class="page-intro">
        <div class="edit-key" aria-hidden="true">
          <i></i>
        </div>
        <div>
          <p class="eyebrow">PRIVATE EDITOR</p>
          <h1>入口を整える</h1>
          <p>この画面はURL末尾の編集鍵で開きます。鍵はサーバーへ平文保存しません。</p>
        </div>
      </header>
      <div class="editor-status" data-editor-status aria-live="polite">
        編集鍵を確かめています…
      </div>
      <section class="maker-grid editor-grid" data-editor-content hidden>
        <div>
          <ProfileForm submitLabel="変更を公開する" />
          <div class="danger-zone">
            <div>
              <strong>公開ページを削除</strong>
              <span>元に戻せません。必要なら先に内容を控えてください。</span>
            </div>
            <button class="danger-button" data-action="delete-profile" type="button">
              削除する
            </button>
          </div>
        </div>
        <div>
          <Preview />
          <a class="public-shortcut" data-public-shortcut target="_blank" rel="noopener noreferrer">
            公開ページを別タブで確認
          </a>
        </div>
      </section>
    </main>
    <script src="/app.js" type="module"></script>
  </Layout>
);

const kindLabels: Record<LinkKind, string> = {
  contact: "CONTACT",
  other: "MORE",
  shop: "SHOP",
  social: "SOCIAL",
  video: "LIVE",
  work: "WORK",
};

const PublicProfile = (props: { input: ProfileInput; profileId: string; slug: string }) => (
  <Layout
    description="入口帖で作られた公開プロフィールです。"
    noindex
    path={`/p/${props.slug}`}
    title={`${props.input.displayName}｜入口帖`}
  >
    <main
      class={`public-profile theme-${props.input.theme}`}
      data-profile-id={props.profileId}
      data-public-root
      data-slug={props.slug}
      id="main"
    >
      <section class="public-card">
        <div class="public-avatar" aria-hidden="true">
          {Array.from(props.input.displayName)[0] ?? "入"}
        </div>
        <p class="public-kicker">CREATOR ENTRANCE</p>
        <h1>{props.input.displayName}</h1>
        {props.input.bio && <p class="public-bio">{props.input.bio}</p>}
        <div class="public-links">
          {props.input.links.map((link) => (
            <a data-outbound href={link.url} rel="noopener noreferrer" target="_blank">
              <span class={`link-symbol ${link.kind}`} aria-hidden="true">
                <i></i>
              </span>
              <span>
                <small>{kindLabels[link.kind]}</small>
                <strong>{link.label}</strong>
                <em>{new URL(link.url).hostname}</em>
              </span>
              <b aria-hidden="true">↗</b>
            </a>
          ))}
        </div>
      </section>
      <div class="public-footer">
        <a href="/">
          <Logo />
          <span>入口帖でつくる</span>
        </a>
        <button data-action="open-report" type="button">
          このページを報告
        </button>
      </div>
    </main>

    <dialog class="report-dialog" data-report-dialog>
      <p class="section-kicker">REPORT</p>
      <h2>このページを報告</h2>
      <p>3つの異なるブラウザーと接続元から報告されると、自動で非表示になります。</p>
      <label>
        <span>理由</span>
        <select data-report-reason>
          <option value="impersonation">なりすまし</option>
          <option value="spam">迷惑・宣伝目的</option>
          <option value="harmful">危険なリンク・内容</option>
          <option value="other">その他</option>
        </select>
      </label>
      <p class="form-state" data-report-state aria-live="polite"></p>
      <div class="form-actions">
        <button class="quiet-button" data-action="close-report" type="button">
          閉じる
        </button>
        <button class="danger-button" data-action="send-report" type="button">
          報告する
        </button>
      </div>
    </dialog>
    <script src="/profile.js" type="module"></script>
  </Layout>
);

const Guide = () => (
  <Layout
    description="入口帖で作品、通販、SNS、配信、仕事依頼先を公開プロフィールにまとめる手順。"
    path="/guide"
    title="使い方｜入口帖"
  >
    <main class="simple-page" id="main">
      <header class="page-intro">
        <div class="mini-route" aria-hidden="true">
          <i></i>
          <i></i>
          <i></i>
        </div>
        <div>
          <p class="eyebrow">使い方</p>
          <h1>一枚から、それぞれの場所へ。</h1>
        </div>
      </header>
      <div class="guide-route">
        <article>
          <span>01</span>
          <div>
            <h2>必要な入口だけ並べる</h2>
            <p>
              作品、通販、SNS、配信、仕事の相談先など、いま案内したいHTTPSリンクを12件まで選びます。
            </p>
          </div>
        </article>
        <article>
          <span>02</span>
          <div>
            <h2>公開URLを紹介する</h2>
            <p>
              ランダムな公開URLをSNSプロフィール、名刺、作品ページなど、自分で選んだ場所へ置きます。
            </p>
          </div>
        </article>
        <article>
          <span>03</span>
          <div>
            <h2>編集URLを自分だけで保管</h2>
            <p>
              編集URLの#以降が256-bitの鍵です。入口帖は平文の鍵を保存しないため、紛失時は新しく作り直します。
            </p>
          </div>
        </article>
        <article>
          <span>04</span>
          <div>
            <h2>活動が変わったら並べ替える</h2>
            <p>リンク名、行き先、順番、雰囲気を更新できます。公開URLは変わりません。</p>
          </div>
        </article>
      </div>
      <section class="guide-boundary">
        <StudioScene />
        <div>
          <h2>置かないもの</h2>
          <p>
            画像、動画埋め込み、HTML、Markdown、連絡先の直接入力、アクセス追跡タグは置けません。外部サービスのAPIにも接続しません。
          </p>
        </div>
      </section>
    </main>
  </Layout>
);

const Privacy = () => (
  <Layout
    description="入口帖の公開内容、編集鍵、匿名計測、報告と非表示の仕組み。"
    path="/privacy"
    title="安全と保存｜入口帖"
  >
    <main class="simple-page" id="main">
      <header class="page-intro">
        <div class="shield-key" aria-hidden="true">
          <i></i>
        </div>
        <div>
          <p class="eyebrow">安全と保存</p>
          <h1>見せる内容と、編集する鍵を分ける。</h1>
        </div>
      </header>
      <div class="privacy-grid">
        <article>
          <span class="privacy-icon public"></span>
          <h2>公開する内容</h2>
          <p>
            表示名、自己紹介、リンク種別、リンク名、HTTPS
            URL、雰囲気は、公開URLを知る人に表示されます。
          </p>
        </article>
        <article>
          <span class="privacy-icon key"></span>
          <h2>編集鍵はハッシュだけ</h2>
          <p>
            256-bitの編集鍵はURLフラグメントに置き、サーバーにはSHA-256ハッシュだけを保存します。
          </p>
        </article>
        <article>
          <span class="privacy-icon report"></span>
          <h2>報告で自動非表示</h2>
          <p>
            同じページが3つの異なるブラウザーと接続元から報告されると非表示になります。公開ディレクトリはありません。
          </p>
        </article>
      </div>
      <section class="privacy-details">
        <h2>送るもの・送らないもの</h2>
        <p>
          改善のため、訪問、作成、更新、公開ページ閲覧、外部リンクを開いた、報告、削除、再訪という許可済み操作名を45日保存します。
        </p>
        <ul>
          <li>
            IPアドレス、User-Agent、リファラー、リンクURL、表示名、自己紹介、リンク名、編集鍵は匿名計測へ保存しません。
          </li>
          <li>
            Cookie、広告SDK、外部アクセス解析、外部SNS
            API、画像アップロード、ファイル埋め込みは使いません。
          </li>
          <li>
            編集URLを知る人は内容を変更・削除できます。公開場所へ貼らず、パスワード管理ツールなどで保管してください。
          </li>
          <li>
            公開先の利用規約と権利を確認し、自分が案内する権限のあるページだけを登録してください。
          </li>
        </ul>
      </section>
    </main>
  </Layout>
);

app.use(
  "*",
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: "same-origin",
    crossOriginResourcePolicy: "same-origin",
    referrerPolicy: "no-referrer",
    strictTransportSecurity: "max-age=31536000; includeSubDomains",
    xContentTypeOptions: "nosniff",
    xFrameOptions: "DENY",
  }),
);

app.use("*", async (c, next) => {
  const incoming = c.req.header("cf-ray")?.split("-")[0] ?? "";
  c.set("requestId", requestIdPattern.test(incoming) ? incoming : crypto.randomUUID());
  await next();
  c.header("Permissions-Policy", "camera=(), geolocation=(), microphone=(), payment=()");
  c.header("X-Request-Id", c.get("requestId"));
  if (c.req.path.startsWith("/api/")) c.header("Cache-Control", "no-store");
});

app.use(
  "*",
  jsxRenderer(({ children }) => html`${children}`),
);

app.get("/", (c) => c.render(<Home />));
app.get("/guide", (c) => c.render(<Guide />));
app.get("/privacy", (c) => c.render(<Privacy />));
app.get("/edit/:slug", (c) => {
  const slug = c.req.param("slug");
  if (!slugPattern.test(slug)) return c.notFound();
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("Cache-Control", "no-store");
  return c.render(<EditPage slug={slug} />);
});
app.get("/p/:slug", async (c) => {
  const slug = c.req.param("slug");
  if (!slugPattern.test(slug)) return c.notFound();
  const row = await findProfile(c.env.DB, slug);
  if (!row || row.status !== "active") return c.notFound();
  let input: unknown;
  try {
    input = JSON.parse(row.payload);
  } catch {
    return c.notFound();
  }
  if (!validProfileInput(input)) return c.notFound();
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("Cache-Control", "no-store");
  return c.render(<PublicProfile input={input} profileId={row.id} slug={slug} />);
});
app.get("/health", (c) => {
  c.header("Cache-Control", "no-store");
  return c.json({ ok: true, reporting: Boolean(c.env.REPORT_HASH_KEY) });
});

app.post("/api/profiles", async (c) => {
  if (!validRequestBoundary(c.req.raw, 8192)) return c.json({ error: "invalid_profile" }, 400);
  const sessionId = sessionFrom(c.req.raw);
  if (!sessionId) return c.json({ error: "invalid_profile" }, 400);
  let input: unknown;
  try {
    input = await parseJson(c.req.raw, 8192);
  } catch {
    return c.json({ error: "invalid_profile" }, 400);
  }
  if (!validProfileInput(input)) return c.json({ error: "invalid_profile" }, 400);

  const isQa = qaFrom(c.req.raw);
  const createdToday = await c.env.DB.prepare(
    `SELECT COUNT(*) AS count FROM product_events
     WHERE name = 'profile_created' AND session_id = ? AND day = ? AND is_qa = ?`,
  )
    .bind(sessionId, day(), isQa)
    .first<{ count: number }>();
  if ((createdToday?.count ?? 0) >= 3) return c.json({ error: "daily_limit" }, 429);

  const id = crypto.randomUUID();
  const slug = randomBase64Url(9);
  const capability = randomBase64Url(32);
  const capabilityHash = await sha256(capability);
  const timestamp = nowSeconds();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO profiles
         (id, slug, capability_hash, payload, status, report_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', 0, ?, ?)`,
    ).bind(id, slug, capabilityHash, JSON.stringify(input), timestamp, timestamp),
    c.env.DB.prepare(
      `INSERT INTO product_events (name, session_id, profile_id, day, created_at, is_qa)
         VALUES ('profile_created', ?, ?, ?, ?, ?)`,
    ).bind(sessionId, id, day(), timestamp, isQa),
  ]);
  return c.json(
    {
      editUrl: `${canonicalOrigin}/edit/${slug}#${capability}`,
      publicUrl: `${canonicalOrigin}/p/${slug}`,
    },
    201,
  );
});

app.get("/api/profiles/:slug", async (c) => {
  const slug = c.req.param("slug");
  if (!slugPattern.test(slug)) return c.json({ error: "not_found" }, 404);
  const row = await authorizedProfile(c.req.raw, c.env.DB, slug);
  if (!row) return c.json({ error: "not_found" }, 404);
  return c.json({
    profile: JSON.parse(row.payload) as ProfileInput,
    publicUrl: `${canonicalOrigin}/p/${slug}`,
    status: row.status,
  });
});

app.put("/api/profiles/:slug", async (c) => {
  if (!validRequestBoundary(c.req.raw, 8192)) return c.json({ error: "invalid_profile" }, 400);
  const slug = c.req.param("slug");
  const sessionId = sessionFrom(c.req.raw);
  if (!slugPattern.test(slug) || !sessionId) return c.json({ error: "invalid_profile" }, 400);
  const row = await authorizedProfile(c.req.raw, c.env.DB, slug);
  if (!row) return c.json({ error: "not_found" }, 404);
  let input: unknown;
  try {
    input = await parseJson(c.req.raw, 8192);
  } catch {
    return c.json({ error: "invalid_profile" }, 400);
  }
  if (!validProfileInput(input)) return c.json({ error: "invalid_profile" }, 400);
  const timestamp = nowSeconds();
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE profiles SET payload = ?, status = 'active', report_count = 0, updated_at = ?
         WHERE id = ?`,
    ).bind(JSON.stringify(input), timestamp, row.id),
    c.env.DB.prepare("DELETE FROM profile_reports WHERE profile_id = ?").bind(row.id),
    c.env.DB.prepare(
      `INSERT INTO product_events (name, session_id, profile_id, day, created_at, is_qa)
         VALUES ('profile_updated', ?, ?, ?, ?, ?)`,
    ).bind(sessionId, row.id, day(), timestamp, qaFrom(c.req.raw)),
  ]);
  return c.json({ ok: true });
});

app.delete("/api/profiles/:slug", async (c) => {
  const slug = c.req.param("slug");
  const sessionId = sessionFrom(c.req.raw);
  if (!slugPattern.test(slug) || !sessionId) return c.json({ error: "invalid_profile" }, 400);
  const row = await authorizedProfile(c.req.raw, c.env.DB, slug);
  if (!row) return c.json({ error: "not_found" }, 404);
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM profiles WHERE id = ?").bind(row.id),
    c.env.DB.prepare(
      `INSERT INTO product_events (name, session_id, profile_id, day, created_at, is_qa)
         VALUES ('profile_deleted', ?, ?, ?, ?, ?)`,
    ).bind(sessionId, row.id, day(), nowSeconds(), qaFrom(c.req.raw)),
  ]);
  return c.body(null, 204);
});

app.post("/api/profiles/:slug/report", async (c) => {
  if (!validRequestBoundary(c.req.raw, 256)) return c.json({ error: "invalid_report" }, 400);
  const slug = c.req.param("slug");
  const sessionId = sessionFrom(c.req.raw);
  if (!slugPattern.test(slug) || !sessionId) return c.json({ error: "invalid_report" }, 400);
  let body: unknown;
  try {
    body = await parseJson(c.req.raw, 256);
  } catch {
    return c.json({ error: "invalid_report" }, 400);
  }
  if (
    !isExactObject(body, ["reason"]) ||
    !reportReasons.has(String((body as { reason?: unknown }).reason))
  ) {
    return c.json({ error: "invalid_report" }, 400);
  }
  const row = await findProfile(c.env.DB, slug);
  if (!row || row.status !== "active") return c.json({ error: "not_found" }, 404);
  const reason = String((body as { reason: string }).reason);
  const reporterHash = await reportFingerprint(c.req.raw, c.env.REPORT_HASH_KEY, row.id, sessionId);
  if (!reporterHash) return c.json({ error: "reporting_unavailable" }, 503);
  const timestamp = nowSeconds();
  const result = await c.env.DB.prepare(
    `INSERT OR IGNORE INTO profile_reports
     (profile_id, session_id, reporter_hash, reason, created_at, is_qa)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(row.id, sessionId, reporterHash, reason, timestamp, qaFrom(c.req.raw))
    .run();
  if ((result.meta.changes ?? 0) === 0) return c.json({ ok: true }, 202);
  const reports = await c.env.DB.prepare(
    "SELECT COUNT(DISTINCT session_id) AS count FROM profile_reports WHERE profile_id = ? AND is_qa = 0",
  )
    .bind(row.id)
    .first<{ count: number }>();
  const hidden = (reports?.count ?? 0) >= 3;
  await c.env.DB.batch([
    c.env.DB.prepare(
      "UPDATE profiles SET report_count = report_count + 1, status = CASE WHEN ? THEN 'hidden' ELSE status END, updated_at = ? WHERE id = ?",
    ).bind(hidden ? 1 : 0, timestamp, row.id),
    c.env.DB.prepare(
      `INSERT INTO product_events (name, session_id, profile_id, day, created_at, is_qa)
         VALUES ('profile_reported', ?, ?, ?, ?, ?)`,
    ).bind(sessionId, row.id, day(), timestamp, qaFrom(c.req.raw)),
  ]);
  return c.json({ hidden, ok: true }, 202);
});

app.post("/api/events", async (c) => {
  if (!validRequestBoundary(c.req.raw, 512)) return c.json({ error: "invalid_event" }, 400);
  const sessionId = sessionFrom(c.req.raw);
  let body: unknown;
  try {
    body = await parseJson(c.req.raw, 512);
  } catch {
    return c.json({ error: "invalid_event" }, 400);
  }
  if (!isExactObject(body, ["name", "profileId"])) {
    return c.json({ error: "invalid_event" }, 400);
  }
  const event = body as { name?: unknown; profileId?: unknown };
  if (
    !sessionId ||
    typeof event.name !== "string" ||
    !browserEventNames.has(event.name) ||
    typeof event.profileId !== "string" ||
    (event.profileId !== "" && !uuidPattern.test(event.profileId))
  ) {
    return c.json({ error: "invalid_event" }, 400);
  }
  await insertEvent(c.env.DB, event.name, sessionId, event.profileId, qaFrom(c.req.raw));
  return c.json({ ok: true }, 202);
});

app.notFound((c) => {
  if (c.req.path.startsWith("/api/")) return c.json({ error: "not_found" }, 404);
  c.status(404);
  return c.render(
    <Layout
      description="お探しの入口は見つかりません。"
      noindex
      path={c.req.path}
      title="入口が見つかりません｜入口帖"
    >
      <main class="not-found" id="main">
        <StudioScene />
        <div>
          <p class="eyebrow">404</p>
          <h1>その入口は、閉じています。</h1>
          <p>URLが違うか、作成者がページを削除した可能性があります。</p>
          <a class="primary-button small" href="/">
            入口帖へ戻る
          </a>
        </div>
      </main>
    </Layout>,
  );
});

const scheduled: ExportedHandlerScheduledHandler<Bindings> = async (_event, env) => {
  const timestamp = nowSeconds();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM product_events WHERE created_at <= ?").bind(
      timestamp - eventLifetime,
    ),
    env.DB.prepare("DELETE FROM profiles WHERE status = 'hidden' AND updated_at <= ?").bind(
      timestamp - hiddenProfileLifetime,
    ),
  ]);
};

export { app, eventNames, scheduled, validProfileInput };

export default {
  fetch: app.fetch,
  scheduled,
} satisfies ExportedHandler<Bindings>;
