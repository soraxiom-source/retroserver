# 設計と検証

## ライブラリの選定

| 候補 | 採用判断 |
| --- | --- |
| EmulatorJS 4.2.3 / GPL-3.0 | 公式リリースの固定版。Libretro WASM、コントローラー割り当て、Safari向け音声再開、ブラウザ描画がそろう。 |
| EmulatorJS版 mGBA 4.2.3 / MPL-2.0 | GBA用。HLE BIOSを利用でき、ゲーム内の保存メモリはコアが扱う。 |
| EmulatorJS版 Gambatte 4.2.3 / GPL-2.0系 | GB・GBC用。GBA側と機種定義を分離できる。 |
| GBA.js / BSD-2-Clause | ブラウザだけで動作する代替候補。初期のGB/GBCと将来の機種はそれぞれ別の統合が必要。 |
| FastAPI 0.165.1 / MIT、Uvicorn 0.55.0 / BSD-3-Clause | HTTP配信とセーブAPI。Python依存関係は同梱の `requirements.txt` に固定。 |

[EmulatorJSリリース](https://github.com/EmulatorJS/EmulatorJS/releases/tag/v4.2.3) · [公式オプション](https://emulatorjs.org/docs/options/) · [公式コア一覧](https://emulatorjs.org/docs4devs/cores/) · [mGBAソース](https://github.com/mgba-emu/mgba) · [Gambatteソース](https://github.com/libretro/gambatte-libretro) · [GBA.js](https://github.com/endrift/gbajs/) · [FastAPI](https://pypi.org/project/fastapi/0.165.1/) · [Uvicorn](https://pypi.org/project/uvicorn/0.55.0/)

初回起動時、公式npmパッケージから配布元の整合性情報と照合して展開します。EmulatorJSのソース・LICENSE、コアパッケージ内部のライセンス文書も取得します。ローダー向けに公式のソースを同じ順序で連結し、更新確認を無効化します。通常プレイは同一オリジン配信です。コア展開ライブラリで必要になるJavaScriptの動的評価をCSPで許可し、接続先はローカルオリジンに制限しています。WASMは非スレッド構成です。

EmulatorJS 4.2.3のファイルシステム準備イベントで、コアが起動する前にMacセーブを仮想ファイルシステムへ置きます。起動後にはコアが実際に選んだファイルパスを検証します。通常セーブとステートの読み書きは同版の `GameManager` に依存するため、EmulatorJSを更新するときはブラウザテストを再実行してください。

## セーブの更新手順

ブラウザはプレイ権を取得し、その時点のリビジョンとセーブを受け取ります。プレイ中にコアへ書き出しを要求し、前回と異なるデータを検出すると、端末に保留コピーを保存したうえで `If-Match` つきで送ります。Mac側ではプレイ権とリビジョンを照合してからバックアップを作り、新しい本体、RTC、現行リビジョンの順で確定します。前世代は先にバックアップへ置きます。書き込みには一時ファイルからの原子的な置換と同期を使います。データルートのプロセスロックにより、単一のサーバープロセスが担当します。

同じハッシュのROMは同じセーブを共有します。改造版などROMのバイト列が変わればセーブ先も変わります。ゲーム移行時は対象ROMに対して明示的にセーブをインポートします。別プロセスからの同期連携はセーブAPIへ接続し、現行リビジョンを直接書き換えない設計です。

## Safariと既知の制約

Safari向けにはユーザー操作で起動し、音声の許可待ちではゲーム画面を覆わず、音声再開ボタンをプレイ画面の外側に表示します。安全領域と可変ビューポートを使い、ゲーム操作領域のスクロール、ズーム、長押し選択を抑制します。iOSがタブを停止・終了すると定期処理も止まります。iOS側のGamepad APIへの公開は機器と接続方式によって変わります。ホーム画面でのスタンドアロン表示とService Workerによるキャッシュは別機能で、後者はセキュアコンテキストを必要とします。[EmulatorJS公式導入ガイド](https://emulatorjs.org/docs/getting-started/) · [WebKitのホーム画面アプリ仕様](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/) · [Service Workers仕様](https://w3c.github.io/ServiceWorker/)

テストは専用ROMフォルダと一時データを使い、既存のROMとセーブを開きません。実機の動作確認には、所有するROMまたは付属スクリプトで生成できるこのSRAMテストROMを使えます。

```sh
qa_dir=$(mktemp -d)
.venv/bin/python tests/make_gba_fixture.py "$qa_dir/roms/gba/sram-test.gba"
RETRO_HOST=127.0.0.1 RETRO_PORT=18766 RETRO_DATA="$qa_dir" ./start.sh
```

別ターミナルで `node tests/browser.mjs http://127.0.0.1:18766` を実行します。Node.js 22以上とMac版Chromeを使用します。Chromeが別のパスにある場合は `CHROME_BIN` を指定します。テストROMのAボタンはSRAMの先頭バイトを加算して画面色を変えます。

### 検証結果（2026-12-05）

| 環境 | 確認できた動作 |
| --- | --- |
| macOS arm64 / Python 3.12 | ストレージテスト4件。ROMヘッダー・重複・シンボリックリンク、単一プレイ権、古いリビジョンの拒否、バックアップ、確定前に書き込みが失敗した場合の保全。 |
| Mac版Chrome・スマートフォン寸法のタッチ入力 | GBAのAボタンでSRAMを更新しMacへ自動保存。別のブラウザプロファイルで復元。ステート保存・読込。ROMのキャッシュ、オフライン再起動での未同期セーブ復元、通信復帰後の再送。 |
| Playwright 1.62.1 / WebKit 26.5 | GBAのキーボード入力、SRAM自動保存と別セッションでの再開、`.sav` のインポートとエクスポート。自作GB・GBC ROMでGambatteの起動。 |
| MacのWi-Fiアドレス | `start.sh` が出力したLAN URLで自作ROM 3本の一覧を取得。 |

iPhone 17e実機は開発機から接続できる状態になく、iPhone 17eシミュレータの表示ウィンドウも開けませんでした。iPhoneのSafariでのLAN接続・音声・マルチタッチ・ホーム画面起動、物理コントローラー、GBAのEEPROM/Flash実カートリッジ由来セーブ、GB/GBCのRTCおよび実機との相互運用は未検証です。macOSのSafari設定は変更せず、WebKitでの検証結果を上記に記録しています。

WebKitで再検証する場合は、検証用ROMフォルダに `tests/make_gb_fixture.py` で出力した `.gb` と `.gbc` を置きます。Playwright 1.62.1でWebKitを導入した環境から、同じ検証用サーバーを指定して `node tests/webkit.mjs http://127.0.0.1:18766` を実行できます。
