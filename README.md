# 生研观察 BioScope · DeepSeek Harness 插件

在 Harness 左侧打开「生研观察」，检索文献、对读摘要、收藏论文或查看公共日报。聊天工具可以离线查阅随包题录。阅读面板的扩展历史索引和部分署名需要联网，首次使用会按需载入。

## 安装

在 [GitHub Releases](https://github.com/Jimmy-ui456/dsh-bioscope/releases) 选择一个正式版本，下载其中一种安装包。可用 SHA256SUMS 核对文件。请勿将 GitHub 自动生成的源码压缩包当作安装包。

- **Windows 一键安装**。先启动一次 Harness 桌面版并退出。完整解压带 windows 的 ZIP 到可长期保留的可写目录，双击「一键安装到DeepSeek Harness.cmd」，按提示重开 Harness。安装器会先备份 desktop 配置与锁文件到 Harness 用户目录的 bioscope-backups，再链接解压目录。移动目录后重新安装。优先使用 Node.js 24，也可使用桌面版自带运行环境。
- **本地插件包**。使用支持本地插件包的 Harness 安装入口，选取发行附件中的 .tgz。安装完成后重启 Harness。已用目录链接安装的用户，请沿用原安装方式，避免同名冲突。

## 使用和更新

- 试试“用 bioscope_search 查询 machine learning，按发表时间列出 5 篇，附 DOI”，或“用 bioscope_daily 查看最新一期公共日报”。工具只读取本地公开题录，结果会进入当前会话。离线检索范围以结果中的 searchable、archiveThrough 和分卷完整性提示为准。
- 阅读面板先读本机快照，再向 [BioScope 公开站](https://jimmy-ui456.github.io/bioscope-daily/) 检查文献和签名阅读器更新。文献自动同步，功能升级由你点击确认。如遇断网或升级失败，继续使用有效版本。请保留安装目录下的 .cache。
- 侧栏另向 GitHub 查询本插件最新正式版。有更新时点击「插件 v…」查看发布说明。插件和阅读器各自编号。升级阅读器不会替换本地插件程序或离线分卷。请在更新本地插件前备份阅读记录，退出 Harness，再按原安装方式升级。旧版 ZIP 可在原目录以外解压后重新链接，保留此前目录便于恢复。
- 收藏、已读和个人主题由当前 Harness 界面的浏览器存储保存。清理应用、切换用户或卸载前，请先在监控设置中导出备份。卸载时先在插件管理器中移除 dsh-bioscope，重启后再删除原解压目录。

## 源码与反馈

[BioScope 主项目](https://github.com/Jimmy-ui456/bioscope-daily) 维护阅读器、数据和插件适配。插件发布仓库提供本次适配源码与 source.json 版本记录。可在发布仓库根目录使用 Node.js 24、npm、Git 和 tar 执行 `node harness/build.mjs <BioScope主仓库目录>`，主仓库应含记录的提交。非 Windows 构建还需要 zip 和 unzip。重新构建的压缩时间可能不同。

[报告插件问题](https://github.com/Jimmy-ui456/dsh-bioscope/issues)时请附 Harness、插件、阅读器的版本和复现步骤，避免贴出个人数据。代码采用 [MIT 许可](LICENSE)，第三方题录、摘要及链接内容遵循其各自使用条件。
