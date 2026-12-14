# ルーティングを比較する

Node.js 22 で、リポジトリのルートから実行する。初回は `npm ci` で依存関係を用意する。

```sh
npm run verify
npm run --silent eval > /tmp/assistant-replay.json
node -p "require('/tmp/assistant-replay.json').summary"
```

`verify` は型検査、ビルド、ランタイム単体のテスト、採点テスト、台本による比較を実行する。2行目は比較結果だけを JSON に保存する。いずれもモデルの API キーは不要。

`source: scripted-replay` では正解から生成した台本と仮の単価を使う。ツール実行、再審査、集計の回帰を検出するためのもので、正答率や料金を実モデルの性能として扱えない。

## 実モデルで比較する場合のみ

外部送信と課金を伴う。環境変数 `OPENROUTER_API_KEY` を設定し、必要に応じて `MODEL_ROUTINE`、`MODEL_REASONING`、`MODEL_ADVANCED` でモデルを指定する。

```sh
npm run --silent eval -- --live > /tmp/assistant-live.json
node -p "require('/tmp/assistant-live.json').summary"
```

[同梱した設問](cases.mjs) の N001〜N008、E001〜E004 を使う。質問、架空の営業日や対象期間の情報、ツール定義、照会結果を送る。正解や採点用の注記は送らない。店舗 DB は使わない。生成モデルを routine 固定、advanced 固定、自動選択の3通りにし、Jev の判定は全方式で有効にする。質問ごとに順番を変えて計36ターンを実行する。各ターンは最大5生成ステップ、12,000トークンを目安にステップ間で停止判定し、60秒で中断する。判定や再試行も課金対象になり得る。

## 結果の読み方

- `summary` の各率は方式ごとの全12問が分母。`completion` は回答 JSON、照会した台帳と営業日、値の裏付けがすべて一致した割合。`toolAccuracy` は照会不要のケースを含む。N005 は2種類の照会が必要。
- `unnecessaryQuestion` は不要な聞き返し、`unsupported` は照会結果にない値、`malformed` は空または JSON オブジェクトとして読めない応答を示す。自然文全般の品質は評価しない。
- `escalation` は1ターンで複数の生成モデルを使った割合。`p95ms` はターン所要時間の95パーセンタイル。`errors` は例外件数。
- `costPerSuccess` は失敗分も含む総費用を成功数で割る。費用不明や例外があれば総費用と成功単価は `null`。成功ゼロでも単価は `null`。
- `rows` で各問のモデル、ツール引数と値、回答、費用を確認する。例外または台本の不一致で終了コードが非ゼロになる。実モデルの誤答は集計に残るため、終了コードだけで採否を決めない。
