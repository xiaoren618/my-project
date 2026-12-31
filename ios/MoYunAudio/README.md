# 墨韵听书 — 原生 iOS + CarPlay 工程

采用 **原生 Swift / UIKit / CarPlay 壳 + 内嵌离线 WebApp (`WKURLSchemeHandler`: `moyun://app/`) + 双向 JS Bridge** 架构，完整复用既有书库解析（TXT/MD/EPUB/DOCX/PDF/M4B）、划线、AI 伴读、WebDAV 与多通道 TTS 能力，并提供原生级后台播放与车机控制。

## 原生能力清单
- **`AVAudioSession`（`.playback` + `.spokenAudio`）**：支持锁屏后台播放、蓝牙 A2DP/AirPlay、来电/Siri 中断自动暂停与恢复、拔出耳机自动暂停。
- **`MPNowPlayingInfoCenter` + `MPRemoteCommandCenter`**：原生锁屏卡片、灵动岛/控制中心、耳机线控与方向盘切章/快进快退。
- **`CarPlay`（`CPTemplateApplicationSceneDelegate`）**：
  - 「书架」`CPListTemplate`（点击直接开始播放并切入正在播放页）
  - 「章节」`CPListTemplate`（同步展示当前章节并支持切章）
  - `CPNowPlayingTemplate`（含 `CPNowPlayingPlaybackRateButton` 一键循环切换倍速 `0.75x / 1.0x / 1.25x / 1.5x / 2.0x`）

## Apple 账号与权限边界说明
- **Xcode CarPlay 模拟器**：免审批，生成工程后即可直接运行测试（菜单：`I/O → External Displays → CarPlay`）。
- **个人免费 Apple ID**：仅支持通过 Xcode USB 连接真机签名侧载，有效期 **7 天**，不支持长期安装、TestFlight 或 CarPlay 真车权限。
- **长期真机安装 / TestFlight / App Store / 真车 CarPlay**：需要付费 **Apple Developer Program（\$99/年）** 签名证书与描述文件；其中真车 CarPlay 还需单独向 Apple 申请批准 `com.apple.developer.carplay-audio` Entitlement。

## 本地打开与编译步骤（需完整 Xcode）
```bash
# 1. 复制最新前端静态文件到 WebApp 目录
cd /Users/biubiu/Downloads/github/moyun-audio
mkdir -p ios/MoYunAudio/WebApp
cp index.html styles.css app.js epub.js manifest.json icon.svg icon-192.png icon-512.png ios/MoYunAudio/WebApp/
cp -R src ios/MoYunAudio/WebApp/

# 2. 使用 XcodeGen 生成 Xcode 工程并打开
brew install xcodegen
cd ios/MoYunAudio
xcodegen generate
open MoYunAudio.xcodeproj
```

## 云端自动打包与真机签名（GitHub Actions）
仓库已配置 `.github/workflows/build-ios-native.yml`：
- **免签名验证构建**：每次推送自动在 `macos-latest` Xcode 上执行真实 Swift + CarPlay 模拟器编译，并上传 `MoYunAudio-Simulator-App` 产物。
- **可选真机签名 `.ipa`**：运行交互式脚本配置 4 个 GitHub Secrets 后，工作流会自动签出可安装真机的 `.ipa`：
  ```bash
  ./ios/setup-signing-secrets.sh
  ```
  所需 Secrets：
  - `IOS_CERT_P12_BASE64`（发布/开发证书 `.p12` 的 Base64）
  - `IOS_CERT_PASSWORD`（`.p12` 导出密码）
  - `IOS_PROVISION_PROFILE_BASE64`（包含 `com.moyun.audio` 的 `.mobileprovision` Base64）
  - `APPLE_TEAM_ID`（10 位 Apple Developer Team ID）
