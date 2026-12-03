# 设计与交付清单

分镜使用归一化坐标，定义为从左上角顺时针排列的四个顶点。页面的边距、对话气泡、尾尖、人物锚点和裁切偏移都使用页面坐标或局部归一化坐标。渲染器通过 SVG polygon/clipPath 裁切画面，读序与绘制层级分别存储。分镜图和文字独立渲染，同一个 SVG 用于编辑与 PNG 输出。项目数据与 Blob 保存在 IndexedDB，ZIP 写入版本化 JSON 和实际图片。

桌面采用三栏布局。手机采用画布优先布局，属性、资源和生图均经底部工具栏打开。Windows 实现采用 Electron。当前环境没有 Rust 和 Visual C++ 工具链，Electron 可在现有 Node 环境打包并用主进程控制本机网络、凭据加密和保存对话框。代价是安装包包含 Chromium，体积高于 Tauri。Android 用 Capacitor，保留同一套 Vue 业务代码。

## 开发顺序

1. 编辑器、项目持久化、导出与触屏回归。
2. Mock 生图、候选历史、V5 参数契约与两个原生桥接。
3. 角色和场景资料库、提示词和脚本导入。
4. 构建 Windows 与 Android，执行测试并记录真机与 API 验证状态。

## 参考实现审查

阅读了 MOSS 仓库 03ccf0a124a0890725d1ef0e49027ec4c81f4916 的 README、NOTICE、版式说明、Vue 编辑器、TypeScript 版式类型及几何逻辑。其版式中心为坐标原点，使用 F、S 等槽位，区分读序与遮挡顺序，并把凸四边形和遮挡关系编译到 MOSS 提示词中。README 明确说明输出是提示词而非像素蒙版。

其 NOTICE 说明版式、UI 和 TypeScript 来自 ST-BaiBai-Image 修改版，且未为原代码声明统一许可。MOSS、原上游及源码修改分支的文件清单均未发现明确 LICENSE。保留来源说明并不足以建立再分发授权。本应用独立编写自己的布局、界面、几何、存储及生图模块，不使用参考仓库的代码、版式数据或示例图片。

- [MOSS 源码与 README](https://github.com/wuhehen176/ComfyUI-MOSS-MangaLayout/tree/03ccf0a124a0890725d1ef0e49027ec4c81f4916)
- [MOSS NOTICE](https://github.com/wuhehen176/ComfyUI-MOSS-MangaLayout/blob/03ccf0a124a0890725d1ef0e49027ec4c81f4916/NOTICE.md)
- [ST-BaiBai-Image 上游](https://github.com/baibai-git/ST-BaiBai-Image)
- [ST-BaiBai-Image 修改分支](https://github.com/wuhehen176/ST-BaiBai-Image)

## NovelAI V5 协议

公开 Swagger 记录了 `POST /ai/generate-image`、Authorization 头、ZIP 返回和请求 JSON 结构。官方模型说明确认 V5 Full、V5 Curated 及角色定位功能。官方网页客户端额外确认实际模型 ID 为 `nai-diffusion-5-full` 和 `nai-diffusion-5-curated`，较低努力档 ID 为 `nai-diffusion-5-full-medium`。V5 当前继续使用 Swagger 中名为 `v4_prompt` 和 `v4_negative_prompt` 的多角色外部标题字段。Medium 固定 14 步和 Euler Ancestral，并隐藏 CFG Rescale。编辑器按模型限制输入字符量。字符数是编辑器上限，服务端仍做实际 tokenizer 和参数验证。

测试连接使用独立的 `GET https://api.novelai.net/user/information`，不会调用生图。生图动作以 ZIP 二进制响应为主，也读取 Swagger 规定的 base64 JSON 图像。测试使用受控 Mock、响应样本及无效 Token，不使用付费账户。

- [NovelAI 图像 API Swagger](https://image.novelai.net/docs/doc.json)
- [NovelAI 账户 API](https://api.novelai.net/docs/)
- [NovelAI V5 模型文档](https://docs.novelai.net/en/image/models/)
- [NovelAI V5 Effort 说明](https://docs.novelai.net/en/image/effort/)
- [NovelAI 官方网页客户端](https://novelai.net/image)
