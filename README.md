# magpie-plugin

自用的 [magpie](https://usemagpie.ai) 插件集合。每个插件一个子目录。

| 目录 | 插件 | 说明 |
| --- | --- | --- |
| `system-prompt-raw/` | `middleware-system-prompt-raw` | 系统提示词中间件（fork 自 `@magpie-community/middleware-system-prompt`），多一个纯文本设置页：提示词按原文粘贴，不用写 JSON、不用把换行转成 `\n`。 |
| `group-time-auto/` | `magpie-group-time-auto` | 时段路由：给路由组按时间段切换模型顺序。每组各存各的规则；某条规则生效时把成员顺序换成它的顺序，没规则生效时还原默认顺序。设置页可选组、排默认顺序、加规则（工作日/周末 + 起止时间 + 顺序）。 |

## 安装

magpie 的 git 安装只认仓库根目录的插件，这里的插件在子目录里，所以先 clone 再按文件夹加载：

```sh
git clone https://github.com/DeerFishSheep/magpie-plugin.git ~/magpie-plugin
magpie plugin add ~/magpie-plugin/system-prompt-raw
```

文件夹就地加载，之后 `git pull` 更新，重启宿主或关掉再打开插件即可生效。

## 注意

- 这些插件与同名社区插件**不要同时开**，会重复生效。
- 中间件跑在 magpie 网关的 moejs 里，没有 Node API、没有 fs、没有网络，改的时候别指望能读文件。
