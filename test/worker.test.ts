import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { app, eventNames, scheduled, validProfileInput, type Bindings } from "../src/worker";

const pathOf = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const migrationPath = pathOf("../migrations/0001_events.sql");
const workerPath = pathOf("../src/worker.tsx");
const appPath = pathOf("../public/app.js");
const profileScriptPath = pathOf("../public/profile.js");
const serviceWorkerPath = pathOf("../public/sw.js");
const stylesPath = pathOf("../public/styles.css");
const manifestPath = pathOf("../public/manifest.webmanifest");
const sitemapPath = pathOf("../public/sitemap.xml");
const robotsPath = pathOf("../public/robots.txt");
const ogPath = pathOf("../public/og.svg");
const metricsPath = pathOf("../ops/product-metrics.sql");
const origin = "https://iriguchi-cho.yhay81.com";
const requestOrigin = "http://localhost";
const primarySession = "a2d0e2f2-66fd-4fd4-8e87-b0ef67ad194a";

const session = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

const profile = {
  bio: "紙ものと小さなWeb作品をつくっています。",
  displayName: "山田 入口",
  links: [
    { kind: "work", label: "作品を見る", url: "https://example.com/work" },
    { kind: "shop", label: "通販", url: "https://shop.example.com/" },
  ],
  theme: "studio",
};

let miniflare: Miniflare;
let bindings: Bindings;

const jsonRequest = (
  body: unknown,
  options: {
    capability?: string;
    contentLength?: number;
    contentType?: string;
    method?: string;
    origin?: string;
    qa?: boolean;
    reporterIp?: string;
    session?: string;
  } = {},
): RequestInit => {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const headers: Record<string, string> = {
    "content-length": String(options.contentLength ?? new TextEncoder().encode(raw).byteLength),
    "content-type": options.contentType ?? "application/json",
    origin: options.origin ?? requestOrigin,
    "x-iriguchi-cho-qa": options.qa ? "1" : "0",
    "x-iriguchi-cho-session": options.session ?? primarySession,
  };
  if (options.capability) headers["x-iriguchi-cho-capability"] = options.capability;
  if (options.reporterIp) headers["cf-connecting-ip"] = options.reporterIp;
  return {
    body: raw,
    headers,
    method: options.method ?? "POST",
  };
};

const capabilityRequest = (
  capability: string,
  options: { method?: string; qa?: boolean; session?: string } = {},
): RequestInit => ({
  headers: {
    "x-iriguchi-cho-capability": capability,
    "x-iriguchi-cho-qa": options.qa ? "1" : "0",
    "x-iriguchi-cho-session": options.session ?? primarySession,
  },
  method: options.method ?? "GET",
});

const createProfile = async (
  options: { input?: typeof profile; qa?: boolean; session?: string } = {},
) => {
  const response = await app.request(
    "/api/profiles",
    jsonRequest(options.input ?? profile, {
      qa: options.qa,
      session: options.session,
    }),
    bindings,
  );
  expect(response.status, await response.clone().text()).toBe(201);
  const payload = await response.json<{ editUrl: string; publicUrl: string }>();
  const editUrl = new URL(payload.editUrl);
  const slug = editUrl.pathname.split("/").at(-1) ?? "";
  const capability = editUrl.hash.slice(1);
  const row = await bindings.DB.prepare("SELECT id FROM profiles WHERE slug = ?")
    .bind(slug)
    .first<{ id: string }>();
  if (!row) throw new Error("created profile was not stored");
  return { capability, id: row.id, payload, slug };
};

const reportProfile = (
  slug: string,
  reporterSession: string,
  options: { qa?: boolean; reason?: string; reporterIp?: string } = {},
) =>
  app.request(
    `/api/profiles/${slug}/report`,
    jsonRequest(
      { reason: options.reason ?? "spam" },
      {
        qa: options.qa,
        reporterIp:
          options.reporterIp ?? `203.0.113.${Math.max(1, Number(reporterSession.slice(-3)) % 255)}`,
        session: reporterSession,
      },
    ),
    bindings,
  );

beforeAll(async () => {
  miniflare = new Miniflare({
    workers: [
      {
        config: {
          name: "iriguchi-cho-test",
          compatibilityDate: "2026-07-27",
          env: { DB: { type: "d1", id: "iriguchi-cho-test" } },
          manifest: {
            mainModule: "index.mjs",
            modules: {
              "index.mjs": {
                type: "esm",
                contents: "export default { fetch() { return new Response('test') } }",
              },
            },
          },
        },
      },
    ],
  });
  const database = await miniflare.getD1Database("DB");
  bindings = {
    ASSETS: { fetch: async () => new Response("asset", { status: 200 }) } as unknown as Fetcher,
    DB: database as unknown as D1Database,
    REPORT_HASH_KEY: "test-report-hmac-key-000000000000000000000000000000000000",
  };
});

beforeEach(async () => {
  const migration = await readFile(migrationPath, "utf8");
  const statements = [
    "DROP TABLE IF EXISTS profile_reports",
    "DROP TABLE IF EXISTS profiles",
    "DROP TABLE IF EXISTS product_events",
    ...migration
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean),
  ];
  await bindings.DB.batch(statements.map((statement) => bindings.DB.prepare(statement)));
});

afterAll(async () => {
  await miniflare.dispose();
});

describe("public pages", () => {
  it.each([
    ["/", 'class="studio-scene"', `${origin}/`],
    ["/guide", 'class="guide-route"', `${origin}/guide`],
    ["/privacy", 'class="privacy-grid"', `${origin}/privacy`],
  ])("%s は製品固有の画面を返す", async (path, marker, canonical) => {
    const response = await app.request(path, undefined, bindings);
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain(marker);
    expect(body).toContain(`href="${canonical}" rel="canonical"`);
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("content-security-policy")).toContain("style-src 'self'");
    expect(response.headers.get("content-security-policy")).not.toContain("unsafe-inline");
    expect(response.headers.get("permissions-policy")).toContain("camera=()");
    expect(response.headers.get("permissions-policy")).toContain("geolocation=()");
    expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/i);
    expect(body).not.toMatch(/成功条件|市場スコア|公開実験|収益性|技術選定/);
  });

  it("プロフィールから4つの活動先へ伸びる制作机を画面で示す", async () => {
    const response = await app.request("/", undefined, bindings);
    const body = await response.text();
    for (const marker of [
      'class="profile-card"',
      'class="door-card work"',
      'class="door-card shop"',
      'class="door-card live"',
      'class="door-card note"',
      'class="profile-preview theme-studio"',
    ]) {
      expect(body).toContain(marker);
    }
    expect(body).toContain("作品、通販、SNS、配信、仕事の相談先");
    expect(body).toMatch(/<script src="\/app\.js" type="module"><\/script>/);
  });

  it("使い方は作成、共有、鍵の保管、更新を示す", async () => {
    const response = await app.request("/guide", undefined, bindings);
    const body = await response.text();
    expect(body).toContain("必要な入口だけ並べる");
    expect(body).toContain("公開URLを紹介する");
    expect(body).toContain("編集URLを自分だけで保管");
    expect(body).toContain("活動が変わったら並べ替える");
  });

  it("公開内容、編集鍵、報告の境界を明記する", async () => {
    const response = await app.request("/privacy", undefined, bindings);
    const body = await response.text();
    expect(body).toContain("公開する内容");
    expect(body).toContain("SHA-256ハッシュ");
    expect(body).toContain("3つの異なるブラウザー");
    expect(body).toContain("公開ディレクトリはありません");
  });

  it("編集ページは有効なslugだけを受け付けnoindexにする", async () => {
    const response = await app.request("/edit/AbcdEfgh_123", undefined, bindings);
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toContain('content="noindex,nofollow" name="robots"');
    expect(body).toContain('data-slug="AbcdEfgh_123"');
    expect((await app.request("/edit/short", undefined, bindings)).status).toBe(404);
  });

  it("未知のページは製品固有の404を返す", async () => {
    const response = await app.request("/missing", undefined, bindings);
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("その入口は、閉じています");
  });

  it("healthはキャッシュしない", async () => {
    const response = await app.request("/health", undefined, bindings);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ ok: true, reporting: true });
  });
});

describe("profile validation", () => {
  it("最小限の公開プロフィールを許可する", () => {
    expect(validProfileInput(profile)).toBe(true);
    expect(validProfileInput({ ...profile, bio: "", links: [profile.links[0]] })).toBe(true);
  });

  it.each([
    ["余分なキー", { ...profile, secret: "x" }],
    ["空の表示名", { ...profile, displayName: "" }],
    ["長い表示名", { ...profile, displayName: "名".repeat(81) }],
    ["URLを含む紹介", { ...profile, bio: "https://example.com を見てください" }],
    ["メールを含む紹介", { ...profile, bio: "me@example.com" }],
    ["電話番号を含む紹介", { ...profile, bio: "090-1234-5678" }],
    ["長い紹介", { ...profile, bio: "あ".repeat(241) }],
    ["入口なし", { ...profile, links: [] }],
    ["入口過多", { ...profile, links: Array(13).fill(profile.links[0]) }],
    ["未知のテーマ", { ...profile, theme: "rainbow" }],
  ])("%s を拒否する", (_label, input) => {
    expect(validProfileInput(input)).toBe(false);
  });

  it.each([
    ["http", "http://example.com"],
    ["認証情報", "https://name:secret@example.com"],
    ["非標準ポート", "https://example.com:8443"],
    ["localhost", "https://localhost/path"],
    ["0.0.0.0", "https://0.0.0.0/path"],
    ["IPv4", "https://192.168.1.1/path"],
    ["IPv6", "https://[::1]/path"],
    [".local", "https://printer.local/path"],
    [".internal", "https://service.internal/path"],
  ])("%s URLを拒否する", (_label, url) => {
    expect(
      validProfileInput({
        ...profile,
        links: [{ kind: "work", label: "作品", url }],
      }),
    ).toBe(false);
  });

  it("リンクの型、名前、正確な形を検証する", () => {
    expect(
      validProfileInput({
        ...profile,
        links: [{ kind: "unknown", label: "作品", url: "https://example.com" }],
      }),
    ).toBe(false);
    expect(
      validProfileInput({
        ...profile,
        links: [{ kind: "work", label: "@me", url: "https://example.com" }],
      }),
    ).toBe(false);
    expect(
      validProfileInput({
        ...profile,
        links: [{ extra: "x", kind: "work", label: "作品", url: "https://example.com" }],
      }),
    ).toBe(false);
  });
});

describe("profile lifecycle", () => {
  it("プロフィールを作成し、平文の編集鍵を保存しない", async () => {
    const created = await createProfile();
    expect(created.slug).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(created.capability).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.payload.publicUrl).toBe(`${origin}/p/${created.slug}`);
    expect(created.payload.publicUrl).not.toContain(created.capability);

    const row = await bindings.DB.prepare(
      "SELECT capability_hash, payload, status FROM profiles WHERE id = ?",
    )
      .bind(created.id)
      .first<{ capability_hash: string; payload: string; status: string }>();
    expect(row?.capability_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.capability_hash).not.toBe(created.capability);
    expect(row?.payload).not.toContain(created.capability);
    expect(row?.status).toBe("active");
  });

  it("公開ページをnoindex・no-storeで表示し、利用者入力をエスケープする", async () => {
    const created = await createProfile({
      input: {
        ...profile,
        bio: "タグではなく文字です",
        displayName: "<script>alert(1)</script>",
        links: [
          {
            kind: "work",
            label: "<img src=x onerror=alert(1)>",
            url: "https://example.com/work",
          },
        ],
      },
    });
    const response = await app.request(`/p/${created.slug}`, undefined, bindings);
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(body).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(body).not.toContain("<script>alert(1)</script>");
    expect(body).toContain('href="https://example.com/work"');
    expect(body).toContain('src="/profile.js"');
  });

  it("編集鍵が一致すると取得でき、不一致は内容を漏らさない", async () => {
    const created = await createProfile();
    const good = await app.request(
      `/api/profiles/${created.slug}`,
      capabilityRequest(created.capability),
      bindings,
    );
    expect(good.status).toBe(200);
    expect(await good.json()).toMatchObject({
      profile,
      publicUrl: `${origin}/p/${created.slug}`,
      status: "active",
    });
    const missing = await app.request(`/api/profiles/${created.slug}`, undefined, bindings);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });
    const wrong = await app.request(
      `/api/profiles/${created.slug}`,
      capabilityRequest("A".repeat(43)),
      bindings,
    );
    expect(wrong.status).toBe(404);
  });

  it("編集鍵で内容を更新し操作を記録する", async () => {
    const created = await createProfile();
    const updated = { ...profile, displayName: "更新した入口", theme: "forest" };
    const response = await app.request(
      `/api/profiles/${created.slug}`,
      jsonRequest(updated, { capability: created.capability, method: "PUT" }),
      bindings,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    const row = await bindings.DB.prepare("SELECT payload FROM profiles WHERE id = ?")
      .bind(created.id)
      .first<{ payload: string }>();
    expect(JSON.parse(row?.payload ?? "{}")).toEqual(updated);
    const event = await bindings.DB.prepare(
      "SELECT name FROM product_events WHERE profile_id = ? ORDER BY id DESC LIMIT 1",
    )
      .bind(created.id)
      .first<{ name: string }>();
    expect(event?.name).toBe("profile_updated");
  });

  it("編集鍵で削除し、公開ページを閉じる", async () => {
    const created = await createProfile();
    const response = await app.request(
      `/api/profiles/${created.slug}`,
      capabilityRequest(created.capability, { method: "DELETE" }),
      bindings,
    );
    expect(response.status).toBe(204);
    expect((await app.request(`/p/${created.slug}`, undefined, bindings)).status).toBe(404);
    const event = await bindings.DB.prepare(
      "SELECT name FROM product_events WHERE profile_id = ? ORDER BY id DESC LIMIT 1",
    )
      .bind(created.id)
      .first<{ name: string }>();
    expect(event?.name).toBe("profile_deleted");
  });

  it("同じブラウザーからは1日3ページまで作れる", async () => {
    await createProfile();
    await createProfile();
    await createProfile();
    const response = await app.request("/api/profiles", jsonRequest(profile), bindings);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: "daily_limit" });
  });

  it.each([
    ["他Origin", jsonRequest(profile, { origin: "https://evil.example" })],
    ["不正なUUID", jsonRequest(profile, { session: "not-a-uuid" })],
    ["不正JSON", jsonRequest("{")],
    ["異なるContent-Type", jsonRequest(profile, { contentType: "text/plain" })],
    ["大きいContent-Length", jsonRequest(profile, { contentLength: 9000 })],
    ["余分なフィールド", jsonRequest({ ...profile, privateNote: "secret" })],
  ])("作成時に%sを拒否する", async (_label, request) => {
    const response = await app.request("/api/profiles", request, bindings);
    expect(response.status).toBe(400);
  });
});

describe("reporting", () => {
  it("異なる3セッションの報告で非表示にする", async () => {
    const created = await createProfile();
    expect((await reportProfile(created.slug, session(1))).status).toBe(202);
    expect((await reportProfile(created.slug, session(2))).status).toBe(202);
    const third = await reportProfile(created.slug, session(3));
    expect(third.status).toBe(202);
    expect(await third.json()).toEqual({ hidden: true, ok: true });
    expect((await app.request(`/p/${created.slug}`, undefined, bindings)).status).toBe(404);
    const row = await bindings.DB.prepare("SELECT report_count, status FROM profiles WHERE id = ?")
      .bind(created.id)
      .first<{ report_count: number; status: string }>();
    expect(row).toEqual({ report_count: 3, status: "hidden" });
  });

  it("同じセッションの重複報告は一度だけ数える", async () => {
    const created = await createProfile();
    await reportProfile(created.slug, session(1));
    const duplicate = await reportProfile(created.slug, session(1));
    expect(duplicate.status).toBe(202);
    expect(await duplicate.json()).toEqual({ ok: true });
    const count = await bindings.DB.prepare(
      "SELECT COUNT(*) AS count FROM profile_reports WHERE profile_id = ?",
    )
      .bind(created.id)
      .first<{ count: number }>();
    expect(count?.count).toBe(1);
  });

  it("同じ接続元でセッションIDだけを変えても一度だけ数える", async () => {
    const created = await createProfile();
    await reportProfile(created.slug, session(1), { reporterIp: "203.0.113.90" });
    await reportProfile(created.slug, session(2), { reporterIp: "203.0.113.90" });
    const count = await bindings.DB.prepare(
      "SELECT COUNT(*) AS count FROM profile_reports WHERE profile_id = ?",
    )
      .bind(created.id)
      .first<{ count: number }>();
    expect(count?.count).toBe(1);
    expect((await app.request(`/p/${created.slug}`, undefined, bindings)).status).toBe(200);
  });

  it("QA報告は自動非表示に使わない", async () => {
    const created = await createProfile({ qa: true });
    for (let index = 1; index <= 4; index += 1) {
      const response = await reportProfile(created.slug, session(index), { qa: true });
      expect(response.status).toBe(202);
      expect((await response.json<{ hidden: boolean }>()).hidden).toBe(false);
    }
    expect((await app.request(`/p/${created.slug}`, undefined, bindings)).status).toBe(200);
  });

  it("修正保存で報告履歴を消し再公開する", async () => {
    const created = await createProfile();
    await reportProfile(created.slug, session(1));
    await reportProfile(created.slug, session(2));
    await reportProfile(created.slug, session(3));
    const response = await app.request(
      `/api/profiles/${created.slug}`,
      jsonRequest(
        { ...profile, bio: "内容を見直しました。" },
        {
          capability: created.capability,
          method: "PUT",
        },
      ),
      bindings,
    );
    expect(response.status).toBe(200);
    const row = await bindings.DB.prepare(
      `SELECT p.report_count, p.status,
       (SELECT COUNT(*) FROM profile_reports r WHERE r.profile_id = p.id) AS reports
       FROM profiles p WHERE p.id = ?`,
    )
      .bind(created.id)
      .first<{ report_count: number; reports: number; status: string }>();
    expect(row).toEqual({ report_count: 0, reports: 0, status: "active" });
    expect((await app.request(`/p/${created.slug}`, undefined, bindings)).status).toBe(200);
  });

  it.each([
    ["未知の理由", { reason: "copyright" }],
    ["余分な項目", { note: "secret", reason: "spam" }],
  ])("%sを拒否する", async (_label, body) => {
    const created = await createProfile();
    const response = await app.request(
      `/api/profiles/${created.slug}/report`,
      jsonRequest(body, { session: session(1) }),
      bindings,
    );
    expect(response.status).toBe(400);
  });
});

describe("anonymous events", () => {
  it.each(["visited", "profile_opened", "outbound_opened", "returned"])(
    "%s を許可する",
    async (name) => {
      const response = await app.request(
        "/api/events",
        jsonRequest({ name, profileId: "" }),
        bindings,
      );
      expect(response.status, await response.clone().text()).toBe(202);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const row = await bindings.DB.prepare(
        "SELECT name, profile_id, session_id, is_qa FROM product_events ORDER BY id DESC LIMIT 1",
      ).first<{
        is_qa: number;
        name: string;
        profile_id: string | null;
        session_id: string;
      }>();
      expect(row).toEqual({
        is_qa: 0,
        name,
        profile_id: null,
        session_id: primarySession,
      });
    },
  );

  it("有効なプロフィールIDとQA区分を記録する", async () => {
    const created = await createProfile({ qa: true });
    const response = await app.request(
      "/api/events",
      jsonRequest(
        { name: "profile_opened", profileId: created.id },
        { qa: true, session: session(9) },
      ),
      bindings,
    );
    expect(response.status).toBe(202);
    const row = await bindings.DB.prepare(
      "SELECT is_qa, profile_id FROM product_events ORDER BY id DESC LIMIT 1",
    ).first<{ is_qa: number; profile_id: string }>();
    expect(row).toEqual({ is_qa: 1, profile_id: created.id });
  });

  it.each([
    ["サーバー操作名", { name: "profile_created", profileId: "" }],
    ["未知の名前", { name: "page_scrolled", profileId: "" }],
    ["余分なフィールド", { name: "visited", profileId: "", url: "secret" }],
    ["プロフィールID欠落", { name: "visited" }],
    ["不正なプロフィールID", { name: "profile_opened", profileId: "not-a-uuid" }],
  ])("%s を拒否する", async (_label, body) => {
    const response = await app.request("/api/events", jsonRequest(body), bindings);
    expect(response.status).toBe(400);
  });

  it("イベント契約にはサーバー操作を含む8種類だけがある", () => {
    expect([...eventNames].sort()).toEqual(
      [
        "outbound_opened",
        "profile_created",
        "profile_deleted",
        "profile_opened",
        "profile_reported",
        "profile_updated",
        "returned",
        "visited",
      ].sort(),
    );
  });

  it("未知のAPIはJSON 404を返す", async () => {
    const response = await app.request("/api/missing", undefined, bindings);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  });
});

describe("retention", () => {
  it("45日を超えたイベントと30日を超えた非表示ページだけを削除する", async () => {
    const now = Math.floor(Date.now() / 1000);
    const hidden = await createProfile({ session: session(21) });
    const active = await createProfile({ session: session(22) });
    await bindings.DB.prepare("UPDATE profiles SET status = 'hidden', updated_at = ? WHERE id = ?")
      .bind(now - 31 * 86400, hidden.id)
      .run();
    await bindings.DB.prepare("UPDATE profiles SET updated_at = ? WHERE id = ?")
      .bind(now - 90 * 86400, active.id)
      .run();
    await bindings.DB.prepare(
      `INSERT INTO product_events
       (name, session_id, profile_id, day, created_at, is_qa)
       VALUES ('visited', ?, NULL, '2026-01-01', ?, 0)`,
    )
      .bind(session(23), now - 46 * 86400)
      .run();

    await scheduled({} as ScheduledController, bindings, {} as ExecutionContext);

    const profiles = await bindings.DB.prepare("SELECT id, status FROM profiles ORDER BY id").all<{
      id: string;
      status: string;
    }>();
    expect(profiles.results).toEqual([{ id: active.id, status: "active" }]);
    const oldEvent = await bindings.DB.prepare(
      "SELECT COUNT(*) AS count FROM product_events WHERE session_id = ?",
    )
      .bind(session(23))
      .first<{ count: number }>();
    expect(oldEvent?.count).toBe(0);
  });
});

describe("release contract", () => {
  it("ブラウザーは同一Originの製品APIだけを呼ぶ", async () => {
    const sources = [
      await readFile(appPath, "utf8"),
      await readFile(profileScriptPath, "utf8"),
    ].join("\n");
    expect(sources).toContain('fetch("/api/events"');
    expect(sources).toContain("fetch(`/api/profiles/${slug}`");
    expect(sources).toContain("fetch(`/api/profiles/${root.dataset.slug}/report`");
    expect(sources).not.toMatch(/fetch\(\s*["']https?:\/\//);
    expect(sources).not.toMatch(/innerHTML|eval\(|new Function/);
  });

  it("テレメトリ表に公開内容や編集鍵の列を持たない", async () => {
    const migration = await readFile(migrationPath, "utf8");
    const eventTable = migration.split("CREATE TABLE product_events")[1];
    expect(eventTable).toContain("CHECK(name IN");
    expect(eventTable).toContain("is_qa");
    expect(eventTable).not.toMatch(
      /\b(display_name|bio|label|url|capability|email|phone|user_agent|ip_address|referrer)\b/i,
    );
  });

  it("計測SQLはQAを除外しページ単位の深さを判定する", async () => {
    const source = await readFile(metricsPath, "utf8");
    expect(source).toContain("WHERE is_qa = 0");
    expect(source).toContain("viewers >= 3");
    expect(source).toContain("outbound_users >= 2");
    expect(source).toContain("updated_day > created_day");
  });

  it("Service Workerは公開・編集ページをキャッシュしない", async () => {
    const source = await readFile(serviceWorkerPath, "utf8");
    expect(source).toContain('const cacheName = "iriguchi-cho-v1"');
    expect(source).toContain('"/profile.js"');
    expect(source).toContain("cacheablePaths.has(url.pathname)");
    expect(source).not.toContain('"/p/"');
    expect(source).not.toContain('"/edit/"');
  });

  it("見出しを32px以下に保つ", async () => {
    const source = await readFile(stylesPath, "utf8");
    expect(source).toContain("clamp(1.75rem, 3.2vw, 2rem)");
    expect(source).not.toMatch(/h1\s*\{[^}]*font-size:\s*(?:[4-9]\d|[1-9]\d{2})px/s);
  });

  it("PWAと検索向けメタデータが製品固有", async () => {
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    const sitemap = await readFile(sitemapPath, "utf8");
    const robots = await readFile(robotsPath, "utf8");
    expect(manifest.name).toBe("入口帖");
    expect(manifest.description).toContain("公開プロフィール");
    expect(sitemap.match(/<url>/g)).toHaveLength(3);
    expect(sitemap).toContain(origin);
    expect(robots).toContain(`${origin}/sitemap.xml`);
    expect(robots).not.toContain("Disallow:");
  });

  it("OGは用途を絵で示す十分なSVG", async () => {
    const source = await readFile(ogPath, "utf8");
    expect(Buffer.byteLength(source)).toBeGreaterThan(2500);
    expect(source).toContain("プロフィールカード");
    expect(source).toContain("WORK");
    expect(source).toContain("SHOP");
    expect(source).toContain("CONTACT");
  });

  it("ワーカーは厳格なCSPと保持期限を持つ", async () => {
    const source = await readFile(workerPath, "utf8");
    expect(source).toContain("styleSrc: [\"'self'\"]");
    expect(source).not.toContain("'unsafe-inline'");
    expect(source).not.toMatch(/style=\{/);
    expect(source).toContain("45 * 86400");
    expect(source).toContain("30 * 86400");
    expect(source).toContain("DELETE FROM product_events WHERE created_at <= ?");
  });
});
