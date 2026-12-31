# 墨韵听书 — 零付费原生 iOS 工程（双 Target）

完全不需要付费 Apple Developer 账号，工程已拆分为两个独立 Target，共享同一套 `Sources/` 与离线 `WebApp/`：

| Target / Scheme | 用途 | 签名要求 | 权限与能力 |
| :--- | :--- | :--- | :--- |
| **`MoYunAudio`** | 个人免费 Apple ID USB **7天真机侧载** | 免费 Personal Team（Automatic） | 无受限 Entitlement（避免免费账号签名报错）；支持原生 `AVAudioSession` 后台播放 + 锁屏/耳机线控 |
| **`MoYunAudioCarPlaySim`** | **Xcode CarPlay 模拟器**免审批调试 | 模拟器免签名 | 启用 `ENABLE_CARPLAY` 与 `CarPlay.framework`（书架 / 章节 / 正在播放 + 倍速切换） |

## 一键准备与打开
```bash
/Users/biubiu/Downloads/github/moyun-audio/ios/run-free-xcode.sh
```
脚本会自动同步最新前端文件到 `WebApp/`、检测是否已安装完整 Xcode（未安装时可一键打开 Mac App Store 免费下载页），并在侧载模式下交互式帮你设置个人唯一 Bundle ID 后缀（防止免费 Apple ID 提示 `Failed to register bundle identifier`）。

## 方式 A：Xcode CarPlay 模拟器调试（免审批）
1. 在 Xcode 打开 `ios/MoYunAudio/MoYunAudio.xcodeproj`；
2. 顶部 Scheme 选择 **`MoYunAudioCarPlaySim`**，运行设备选任意 **iPhone 模拟器**，点击 **Run (⌘R)**；
3. 在模拟器顶部菜单打开：**`I/O → External Displays → CarPlay`**，即可看到墨韵听书车机界面（书架 / 章节 / 正在播放 / 倍速切换）。

## 方式 B：个人免费 Apple ID USB 侧载到 iPhone（7天有效）
1. 用数据线连接 iPhone 到 Mac，在 iPhone 上点击「信任此电脑」，并在「设置 → 隐私与安全性」开启「开发者模式」；
2. 在 Xcode 顶部菜单 **`Xcode → Settings → Accounts`** 添加你的普通免费 Apple ID；
3. 顶部 Scheme 选择 **`MoYunAudio`**，在 `Signing & Capabilities` 中选择你的 **Personal Team**（如提示 Bundle ID 冲突，改为你自己的唯一后缀，如 `com.你的昵称.moyun.audio`）；
4. 目标设备选择你的 **iPhone**，点击 **Run (⌘R)** 安装；
5. 首次在 iPhone 启动前，前往「设置 → 通用 → VPN 与设备管理」信任你的开发者账号。
6. 每隔 **7 天**重新插线点一次 Run 即可续签。

## 云端编译验证（零付费）
仓库工作流 `.github/workflows/build-ios-native.yml` 在 `macos-15-intel` 上自动编译验证上述两个免费 Scheme，并上传免签名的 `MoYunAudioCarPlaySim.app` 模拟器产物。
