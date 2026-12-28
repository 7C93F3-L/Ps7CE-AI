# Ps7CE-AI

在 Photoshop 里用选区、图层和画板操作 ComfyUI。可以移除画面中的物体、替换背景、扩图，或根据参考图创作新画面。生成结果回填到 Photoshop，便于继续调整。

**[下载 Windows 安装包](https://github.com/7C93F3-L/Ps7CE-AI/releases/download/v0.6.3/Ps7CE-AI-0.6.3-Windows.zip)** · [版本说明与 SHA-256 校验文件](https://github.com/7C93F3-L/Ps7CE-AI/releases/latest)

| 主面板 · 编辑合成 | 设置 · ComfyUI 与模型 |
| :---: | :---: |
| ![Ps7CE-AI 主面板](screenshots/main.png) | ![Ps7CE-AI 设置页](screenshots/settings.png) |

## 安装

需要 Windows、Photoshop 25.0 或更高版本，以及已配好所需模型的 [ComfyUI](https://github.com/Comfy-Org/ComfyUI)。插件自带工作流，安装包不含 ComfyUI 和模型权重。

1. 下载 **Ps7CE-AI-0.6.3-Windows.zip**，完整解压。
2. 保存工作并退出 Photoshop，双击 **安装.cmd**。更新时直接覆盖安装，保留原设置。
3. 打开 Photoshop，在 **增效工具 → Ps7CE-AI** 中打开面板。
4. 启动 ComfyUI，点击 **检查连接**。默认地址为 `http://127.0.0.1:8188`。端口或主机不同时，在 **设置 → ComfyUI 设置** 中填写完整地址。

安装脚本将 UXP 插件登记到当前 Windows 用户的 Photoshop 插件列表。安装完成后可删除解压目录。卸载时先退出 Photoshop，再双击 **卸载.cmd**。**卸载会一并清除插件设置、缓存和安装备份。**

从 0.6.3 起，设置页底部的 **项目主页** 可打开 GitHub 仓库。只有按下 **检查更新** 后，插件才会查询 GitHub 最新正式版。发现新版后，按钮变为 **点击下载**，再次按下即可通过浏览器下载 Windows 安装包。插件不会自动安装。

## 开始使用

打开一张 RGB 图像，用套索选中要移除的物体，给边缘和阴影留些空间。展开 **编辑合成 → 局部移除**，点击 **移除选区**，在新图层中检查结果。

| 入口 | 功能 |
| --- | --- |
| 编辑合成 | 局部移除、局部修改、参考替换、图像融合、画布扩展、背景编辑 |
| 生成创作 | 文生素材、风格参考、风格迁移 |
| 画面处理 | 画质提升、图像放大 |
| 自由编辑 | 文生图、单图或多图编辑，图像编辑可选跟随原图或画布比例 |

在 **设置 → AI 模型** 中填写 ComfyUI 中实际显示的模型文件名，包含子目录。面板会根据模型能力显示可用功能。

- **Qwen Image 2.1** 支持透明素材、背景移除和风格参考。风格参考使用当前图层，提示词留空时每次生成一张系列图。
- **MiniMax H3** 支持整图编辑、背景更换和风格迁移。选区可转为图层蒙版。自由编辑中可用 `<Picture 1>` 等编号指代输入图。
- **SeedVR2** 用于图像放大。

### 从面板启动本机 ComfyUI

在 **设置 → ComfyUI 设置 → 启动文件** 选择可信的 `.bat` 或 `.cmd`，再点击底部 **启动 ComfyUI**。请核对 Photoshop 授权提示中的脚本路径，确保脚本的端口与插件设置一致。

插件会先检查服务状态，通过临时 CMD 切到启动文件所在目录运行脚本。控制台保留运行，退出服务可在控制台按 Ctrl+C。远程连接隐藏启动入口。选择远程地址后，任务所需的图像和提示词会发送到该服务，请使用可信的服务地址。

## 开发

插件源码位于 `plugin/`。可用 Adobe UXP Developer Tool 加载 `plugin/manifest.json`。在 Windows 上使用 Node.js 24 和 PowerShell 运行以下命令，无需安装 npm 依赖。

```powershell
npm.cmd test
npm.cmd run check
npm.cmd run package:installer
```

安装包和 SHA-256 校验文件生成在 `dist/`。自动化测试不需要模型权重。完整出图需要在 Photoshop 和 ComfyUI 中验证。

## 许可证

Ps7CE-AI 插件（含已发布的 0.6.2 版）采用 [MIT 许可证](LICENSE)。分发插件或其主要部分时，请保留版权声明和许可全文。Photoshop、ComfyUI 和模型权重各自遵循原有许可。
