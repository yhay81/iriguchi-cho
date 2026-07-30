# Metrics

D1には公開プロフィール本体とは別に、許可した操作名、ランダムなセッションID、対象プロフィールID、日付、作成時刻、QA区分だけを45日保存します。リンクURL、表示名、自己紹介、リンク名、編集鍵、IPアドレス、User-Agent、リファラーは匿名操作ログへ保存しません。

## ファネル

- `visited`
- `profile_created`, `profile_updated`
- `profile_opened`, `outbound_opened`
- `profile_reported`, `profile_deleted`
- `returned`

## 深さ

- `profiles_with_three_viewers`: 異なる3セッション以上に開かれた公開ページ
- `profiles_with_two_outbound_users`: 異なる2セッション以上が外部リンクを開いた公開ページ
- `qualified_profiles`: 上記2条件を両方満たす公開ページ
- `profiles_updated_later`: 作成日より後の日に更新された公開ページ

`is_qa = 1` は集計から除外します。公開ページの閲覧や自動QAだけでは実利用者と判断しません。
