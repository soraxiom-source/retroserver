# SORAXIOM RetroServer

*English summary: a small Python server that lets iPhones and PCs on your home network play your own GBA / GBC / GB game files in the browser (EmulatorJS with mGBA / Gambatte). Games run in each browser; the Mac only serves the files and keeps the saves, with revisions, conflict handling and backups. No ROMs, BIOS files or emulator binaries are included.*

解説記事: https://hack.soraxiom.com/retroserver-gba-in-iphone-browser/ （2026年12月21日公開）

> **ROM について**: このリポジトリにはゲームの ROM・BIOS・セーブは入っていません。自分が所有するカートリッジから、法律の範囲で用意したものだけを使ってください。エミュレーター（EmulatorJS・mGBA・Gambatte）は同梱せず、初回起動時に公式の配布元から取得します（それぞれのライセンスに従います）。

同じWi-Fiに接続したiPhoneやPCで、Macに置いたGBA・GBC・GBのROMを遊べます。エミュレーション、映像、音声、入力は各ブラウザで処理します。MacはROMの配信とセーブの保管を担当します。

## 導入と起動

MacにPython 3.11以上を用意し、ターミナルで実行します。

```sh
cd RetroServer   # このリポジトリを置いた場所
./start.sh
```

初回は仮想環境を作り、固定版のPython依存ライブラリとEmulatorJS・mGBA・Gambatteを公式レジストリから取得します。初回以降、端末側でエミュレータを読み込むためのインターネット接続は不要です。PythonがPATHにない場合は `RETRO_PYTHON=/path/to/python3 ./start.sh` で指定できます。

初回起動で作成される `data/roms/{gba,gbc,gb}/` に、所有する未圧縮のROMを置きます。フォルダは再帰的に走査するため、同じ機種フォルダ内をさらに整理できます。ファイルは移動せずに検出します。 ゲーム一覧の「ROMを追加」からも未圧縮のROMを選択できます。1本32 MiBまでで、Macの機種別ROMフォルダに保存されます。同じ内容のROMは再登録されず、同じファイル名の場合は別名で保存されます。シンボリックリンクは対象外です。ROMを追加したら「一覧を更新」を押すか、一覧の定期更新を待ちます。

iPhoneのSafariでは、同じWi-Fiに接続して、起動時に表示された「iPhone / PC」のURLを開きます。例は `http://192.168.1.20:8766` です。Macからは `http://localhost:8766` を使えます。サーバーを停止するときはターミナルで Control-C を押します。

| 設定 | 既定値 |
| --- | --- |
| `RETRO_PORT` | `8766` |
| `RETRO_HOST` | `0.0.0.0`。Macだけで試すときは `127.0.0.1` |
| `RETRO_DATA` | プロジェクト内の `data` |
| `RETRO_ROMS` | `RETRO_DATA/roms`。既存ROMフォルダも指定可能 |
| `RETRO_CERT` / `RETRO_KEY` | HTTPSの証明書と秘密鍵。両方指定 |
| `RETRO_ALLOWED_HOSTS` | LAN用の追加ホスト名をカンマ区切りで指定 |

信頼できるLAN内で利用してください。LAN内の利用者はROM・セーブにアクセスできます。ルーターのポート転送は使いません。URLが開けない場合は、Macのファイアウォールと、Wi-Fiの端末間通信設定を確認してください。

## 操作

ゲーム一覧から選び、「ゲームを開始」を押します。iPhoneで「音声を有効にする」が表示されたらタップします。GBAのゲーム画面が白いままの場合は、「設定」から「互換表示で開き直す」か「音声なしで開き直す」を選べます。縦横画面でタッチボタンが表示され、「設定」から左右の配置、余白、上下位置、サイズ、透明度を調整できます。

PCはゲーム画面をクリックして操作します。キーや、OSとブラウザが認識したBluetooth・USBコントローラーは「設定」→「キー・コントローラー割り当て」で変更できます。「拡大」はブラウザ内のプレイ領域を広げます。お気に入り、最近プレイしたゲーム、操作設定は端末ごとに保存します。

## 通常セーブ

1. ゲーム内のセーブを実行します。プレイ中は約4秒ごとにカートリッジの保存領域を確認します。「Macへ同期」で即時確認できます。
2. 「Mac保存済み」と時刻が表示されたら、Macが保存を承認済みです。「設定」→「Macの .sav」でMac上の内容を確認・書き出しできます。
3. 別端末へ移るときは「一覧」に戻ってプレイ権を解放します。プレイ中と表示されたときは「この端末で引き継ぐ」で即時に再開できます。古いタブのプレイ権が無効になり、Macに最後に保存したところから始まります。

| データ | Mac上の位置 |
| --- | --- |
| 通常セーブの現行リビジョン | `data/saves/<ROMのSHA-256>/current.json` |
| 通常セーブ本体 | `data/saves/<SHA-256>/<revision>/game.sav` |
| コアが別に出力するRTC | 同じフォルダ内の `game.rtc` |
| ステート | `data/states/<SHA-256>/<slot>.state` |
| 更新前のバックアップ | `data/backups/<SHA-256>/save/` または `state-<slot>/`。各10世代 |

「設定」から生の `.sav` / `.srm` を読み込めます。現在のコアの保存サイズが分かる場合は同じサイズが必要です。Flash、EEPROM、SRAMの処理とRTCの内部表現は各コアに依存します。コアが扱うデータをそのまま保存し、先頭ヘッダーの推測、切り詰め、パディング、別エミュレータ独自形式の変換は行いません。RTCが別ファイルなら通常同期で同じ世代に保持し、別途書き出せます。現在、RTC単体の読み込みには対応していません。

通信切断中の通常セーブはIndexedDBに一時保持し、プレイ画面の復帰時や定期チェックで再送します。別端末により先に正本が更新された場合は未同期分を保持して競合を表示します。「未同期 .sav」で退避してから「Macのセーブで開き直す」を選べます。ブラウザを強制終了する前は「Mac保存済み」を確認してください。

ステートは5スロットあります。書き込んだコア名、EmulatorJSの固定パッケージ版、保存日時を表示します。Macへ接続した状態で保存・読込できます。ROMまたはコア・版が合う必要があります。

## Tailscale経由でiPhoneから遊ぶ

MacとiPhoneを同じTailscaleネットワークに接続します。Macで以下を実行し、iPhoneのSafariで表示されたURLを開きます。引数はiPhone側のTailscale IPv4です。

```sh
./start-vpn.sh <iPhoneのTailscale IPv4>
```

VPNモードはMacのTailscale IPv4で待ち受け、指定したiPhoneとMac自身からの接続を受け付けます。LANモードと同時に起動する場合は、別々のデータルートが必要です。VPN通信はTailscaleのトンネル内を通ります。SafariのService Workerを使う場合は、別途ブラウザが信頼するHTTPSを設定してください。

## PWAとオフライン

通常のLAN内HTTPで遊べます。Service Workerによるオフライン起動には、iPhoneが信頼する証明書でのHTTPSが必要です。アクセスするLAN IPまたはホスト名を証明書のSANに含めてください。証明書と秘密鍵を `RETRO_CERT` と `RETRO_KEY` で指定します。LAN内CAを使う場合は、iPhoneにもそのCAの信頼設定が必要です。

Safariの共有メニューから「ホーム画面に追加」を選びます。オフラインで使う端末では、オンラインのうちにその起動方法でゲームを開き、「設定」→「このゲームを端末に保存」を押します。ROMと対応コアが端末に保存されます。ブラウザがストレージを整理すると、キャッシュと未同期セーブが消える場合があります。閉じたアプリをバックグラウンドで起動して再同期する機能はありません。

## 検証と今後

```sh
.venv/bin/python -m unittest discover -s tests -v
```

自作GBAテストROMの生成方法、ブラウザ検証、採用ライブラリの比較、既知の制約は [設計と検証](docs/architecture.md) にまとめています。ChromeとPlaywrightのWebKit 26.5で、自作GBA ROMのMacへの通常セーブと再起動後の復元を確認しました。iPhone 実機での長時間の確認はまだです。次の優先項目はiPhone 17e実機でのLAN・音声・長時間プレイ、GB/GBCの各セーブ方式とRTCの検証、実機セーブ交換用の変換、FC・SFC・NDSの追加です。Macと外部機器との同期や通信周辺機器は、ブラウザ側のコアから独立した接続機能として拡張します。
