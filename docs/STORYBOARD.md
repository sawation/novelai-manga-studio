# Studio v4 分镜与镜头

运行时校验以 `src/core/ScriptDirector.ts` 和 `src/core/Camera.ts` 为准。分镜对话框的「给分镜 AI 的格式提示词」可复制给 DeepSeek 等工具，来源是 `src/core/StoryboardGuide.ts`。Studio 导入 AI 交付的 JSON，Skill 由使用者在外部 AI 工具加载。

## 脚本、镜头与修订

- 单页 `{"version":4,"name":"页名","panels":[...]}`。多页 `{"version":4,"pages":[{"name":"页名","panels":[...]}]}`。每页一至六十格，`chapter` 和 `next` 可省。每格必填 `frame`、`shot`（可为 `{}`）、非空英文 `prompt`。保留 JSON 类型、合法画框和人物点位检查。
- `frame` 用整页 0–100 百分比，为 `[左,上,右,下]` 或从左上顺时针的凸四边形。格序就是读序。复杂破框或曲线在 `shot.extra` 记录后期要求。
- 六组镜头决策对应 `shotSize`、`cameraHeight`、`cameraPitch`、`cameraYaw`、`perspective`、`cameraDistance` 与 `subjectScale`。`viewRelation` 独立表示过肩、主观、反打等取景关系。荷兰式倾斜可在镜头自由描述中写画面滚转或倾斜地平线，透视字段另写需要的透视表现。
- 上述字段和 `customCamera`、`cameraPrompt` 都是可选字符串，每项上限 12,000 字符。可组合，也可用程序从未预设的说法。已知中文预设可转换为英文，其余文字原样参与提示词（复杂描述优先给英文）。未来扩展字段在 `shot` 内保存和往返，但只有已定义的镜头字段参与构词。
- `shot.cameraPrompt` 去除首尾空白后若非空，用作唯一镜头提示词，其他字段仍可供编辑。空串恢复组合，按景别、高度、俯仰、水平朝向、距离、透视、占幅、取景关系的顺序，加 `customCamera`。中文导演备忘可写 `composition`、`action`、`expression`、`background`、`purpose`、`extra`。
- 软件把画风、镜头与场景正文合入正向提示词。NovelAI 请求的 `input` 和 `parameters.v4_prompt.caption.base_caption` 使用同一结果。场景正文保留作者文字，尤其是从旧稿继承的自然语言。编辑镜头时，如正文也写有旧机位，应同步改正文。「生图 → 查看最终提示词」可核对。局部重绘继续采用自己独立的提示词模式。
- 局部修订 `{"version":4,"mode":"patch","pageId":"原页ID","panels":[{"panelId":"原格ID","shot":{"cameraPrompt":"low rear three-quarter view"}}]}`，也可用从 1 开始的 `index`。省略字段保留原值，`shot` 逐字段合并，提交 `space` 时给整格对象。提交 `cast`、`say`、`sfx` 时给完整数组，`sfx:[]` 清空。整页同格数修订只应用相较导入底本的改动，保留其他本地镜头编辑。
- 版本 1 章节格式、版本 2 单页、版本 3 单页／多页／补丁仍可使用。「提取当前页给 AI」输出 v4。旧 `shot.distance` 转成 `shotSize`。`angle` 中平视、俯视、仰视讯息进入 `cameraPitch`，过肩、主观进入 `viewRelation`，其余文字进入 `customCamera`。显式新字段优先。旧项目备份打开时走同一镜头迁移。

## 人物空间与镜头

- `cast` 在格内最多 22 槽，人物写 `id`（跨格稳定的短 ID）和 `role`（角色库名称）。`characterId` 是项目内绑定字段。物件用 `kind:"object"` 与格内 0–100 的 `at:[x,y]`，无需人物 ID。旧人像 `at` 可导入。
- `space.w:[[id,x,y,heading?]]` 是实际走位；`space.cam:[x,y,heading]` 只表示同一张平面图的镜头位置与水平朝向。0° 朝上，顺时针增加。参与同场正反打的未移动人物沿用 `w`。在反面重定相机和画面点，按新视角重写镜头词。
- `space.s:[[id,x,y,face?,pose?,depth?]]` 是可见中心，按画格外接框计算。斜格还需检查实际边界。两张图各以左上为原点，X 右、Y 下，0–100。朝向 `f/b/l/r/-` 表示朝镜头／背镜头／朝画面左／朝画面右／未指定。姿势 `stand/sit/kneel/lie/walk/run/-`，层级 `-1/0/1` 表示背景／中景／前景。互动物件、人手与身体左右写实际可见动作，点位自动生成角色坐标、屏幕朝向、姿势和层级词。
- `space.rel:[[from,kind,to]]` 支持 `near`、`faces`、`actor-left`、`screen-left`、`in-front`。关系两端用对应空间存在的 ID。`actor-left` 是目标的身体左侧。`screen-left` 是画面左侧。点位图是二维安排工具，`subjectScale` 的文字不会缩放点位或投影出画幅。
- `say` 写 `[[说话人,台词]]`，`sfx` 写对象数组，`at` 省略默认居中，`scale` 默认 1，`direction` 默认 `horizontal`。保留关键接触点、主体识别与字面避让。

## 一格示例

```json
{
  "version": 4,
  "name": "拱门下",
  "panels": [{
    "frame": [5, 5, 95, 95],
    "shot": {
      "shotSize": "远景",
      "cameraHeight": "贴地",
      "cameraPitch": "极端仰视",
      "cameraDistance": "远距离",
      "perspective": "广角",
      "subjectScale": "人物全身约占画高 20%",
      "cameraPrompt": "worm's-eye view, ground-level wide shot looking sharply upward, distant full-body figure about one fifth of the frame height"
    },
    "prompt": "1girl beneath a massive stone arch. Its vertical edges converge high above the figure. A sliver of pavement and a broad patch of sky remain visible.",
    "cast": [{"id":"A","role":"小遥","action":"Holds a folded umbrella by its handle."}],
    "space": {"s":[["A",52,72,"f","stand"]]}
  }]
}
```
