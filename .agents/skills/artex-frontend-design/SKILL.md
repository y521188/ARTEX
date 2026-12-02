---
name: artex-frontend-design
description: 为 ARTEX 设计和实现新的前端页面或独立界面区域。适用于工作台、设置页、侧边栏和对话区等，指导页面层级、组件选择、可调整的尺寸和浏览器验收。
---

# ARTEX 前端设计

## 新页面怎么做

1. 用一句话说清用户来这里做什么。看一个用途相近的现有页面，先复用项目的页面框架、`web/src/components/ui/` 组件和 `web/src/app/globals.css` 主题变量。实施范围以本次请求为准。
2. 先用真实标题、内容和按钮文案排出基本结构。每个操作区通常突出一个主要动作。相关内容靠近，同级内容对齐，用留白表现层级。列表、表单和对话区分别按各自的阅读和操作方式组织。
3. 每加一个容器、分隔线或动效，先判断它是否帮助分组、说明状态或反馈操作。装饰性徽标、渐变、阴影和卡片套卡片默认省略。先让基本布局成立，再根据实际页面微调。

## 尺寸起点

仓库现有组件是默认参考。以下对话区尺寸是新界面的试排值，按真实内容和可用宽度调整。

| 部位 | 从这里开始 | 何时调整 |
| --- | --- | --- |
| 按钮 | 复用 `web/src/components/ui/button.tsx`。桌面普通按钮用默认 `h-8`（通常为 32px），同一操作组保持等高。主操作用实心样式，次要操作用描边或弱化样式。 | 有触屏场景时，常用操作优先给约 44 × 44 CSS px 的可点击区域。仅图标按钮要有可访问名称，键盘焦点应清晰可见。 |
| 导航侧边栏 | 复用 `web/src/components/ui/sidebar.tsx`。组件宽度基准为展开 `16rem`、收起图标栏 `3rem`、移动端抽屉 `18rem`。 | 导航标题频繁截断或挤压主区时，用项目支持的真实语言试排。先调整导航分组或折叠方式，确实需要时再通过组件入口调宽。 |
| 对话栏 | 独立对话页从 `42rem`（约 672px）的阅读列上限试起，让消息区和输入区左右对齐。附属于工作台的对话面板可从 `22rem`（约 352px）试起。 | 用带中文长段落、链接和代码块的样本检查。窄屏让阅读列随容器收缩并保留内边距。并排放不下时，让附属对话区切为抽屉或独立视图。 |

新加的布局尺寸放在对应容器的一个位置。已有共享组件尺寸通过现有 variant、prop 或 CSS 变量调整，方便后续小步微调。

## 交付前看实际页面

能运行时，在浏览器看一张桌面图和一张窄屏图，可用 1440px 和 390px 起步。用真实内容检查主动作是否显眼、长文字是否挤坏布局，再用键盘走一遍主要操作。调整某个尺寸时，优先比较只改变这一项的两张截图。无法运行时，在交付说明中标明缺少浏览器验证。

## 参考

- 从真实内容出发，用排版和视觉结构传递信息。[Anthropic frontend-design](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md)
- 侧边栏的宽度变量、折叠和移动端抽屉。[shadcn/ui Sidebar 源码](https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/new-york-v4/ui/sidebar.tsx)
- 按钮按使用密度选择尺寸。[IBM Carbon 按钮规格](https://www.carbondesignsystem.com/building-blocks/core/components/button/specifications)
- 44 × 44 CSS px 是 WCAG 的增强触控目标尺寸，有适用例外。[W3C 目标尺寸指南](https://www.w3.org/WAI/WCAG22/Understanding/target-size-enhanced)
- 用行长判断阅读列宽度，并按实际内容调整。[GOV.UK 布局指南](https://design-system.service.gov.uk/styles/layout/)
