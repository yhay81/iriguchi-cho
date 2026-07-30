# 入口帖

作品、通販、SNS、配信、仕事の相談先を、一枚の公開プロフィールから案内する日本語Webアプリです。

- 本番: <https://iriguchi-cho.yhay81.com>
- 所有: yhay81 の個人プロジェクト
- ライセンス: MIT

## 境界

表示名、短い自己紹介、12件までのHTTPSリンク、配色だけを扱います。画像・動画埋め込み・HTML・Markdown・メールアドレス・電話番号・外部トラッキングタグは受け付けません。公開ディレクトリやサイト内検索はなく、作成者が自分で共有したランダムURLを知る人だけがページを開けます。

会員登録はありません。作成時に一度だけ発行する編集URLのフラグメントが256-bitの編集鍵です。サーバーにはSHA-256ハッシュだけを保存し、鍵の再発行や復元はしません。

## 開発

Node.js 24 LTS と npm 11 を使います。

```powershell
npm install
npm run release:check
npm run check
npm test
npm run build
npm run dev
```

## 公開

```powershell
npx wrangler d1 migrations apply iriguchi-cho --remote
npm run deploy
npx wrangler secret put REPORT_HASH_KEY
npm run indexnow
npm run metrics
```

`REPORT_HASH_KEY` には32文字以上のランダム値を安全なプロンプトから設定します。ソースや設定ファイルへ保存しません。最初の `secret put` は、同じコードを秘密値付きの新しいWorkerバージョンとして直ちに配信します。
