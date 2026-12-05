# 锁骰格并排核对（只改可重复使用骰杯的一处输入）

生成时间：2026-12-05T09:56:39.055Z

- 输入 A：`test/reference-input.json`，seed=20261205
- 输入 B：`test/mutation-input.json`，seed=20261206
- 叶子差异（必须恰好一处）：`seed: 20261205 → 20261206`

| 核对项 | A 参考输入 | B 仅改 seed |
| --- | --- | --- |
| 唯一变更输入 | seed=20261205 | seed=20261206 |
| 锁定格位（身份） | `[{"slotId":"d2","index":2,"lockIdentity":"d2","face":3,"ownerPlayerId":"P1","ownerName":"玩家一","lockedSeq":2,"publicTick":2,"publicAt":"T+0002"}]` | `[{"slotId":"d2","index":2,"lockIdentity":"d2","face":2,"ownerPlayerId":"P1","ownerName":"玩家一","lockedSeq":2,"publicTick":2,"publicAt":"T+0002"}]` |
| 所属玩家 / 公开时点 | 玩家一 / seq2 / T+0002 | 玩家一 / seq2 / T+0002 |
| 锁骰格实际面值（JS） | 3 | 2 |
| 锁骰格预期面值（Python 独立预言机） | 3 | 2 |
| 开局五面 | `[4,6,3,6,6]` | `[4,6,2,6,4]` |
| 重掷后五面 | `[5,1,3,4,1]` | `[4,3,2,4,4]` |
| 接收重掷抽数的骰位 | `["d0","d1","d3","d4"]` | `["d0","d1","d3","d4"]` |
| 面值实际发生变化的骰位 | `["d0:4→5","d1:6→1","d3:6→4","d4:6→1"]` | `["d1:6→3","d3:6→4"]` |
| RNG 终态 / 抽数 | 483237976 / 9 | 2668152837 / 9 |
| 锁骰格逐字段匹配预言机 | true | true |

## 附加：全锁定仍请求重掷

- 预期结论：未动骰子的点数稳定；实际五面 [2,1,4,2,3]，预言机 [2,1,4,2,3]，一致=true
- 日志：全部 5 个骰位均已锁定，仍收到重掷请求：本次为空操作，未动骰子的点数稳定（d0=2、d1=1、d2=4、d3=2、d4=3）；不抽取种子、不消耗重掷次数（剩余 2 次）。

## 附加：放弃最后一次重掷又反悔

- 事件次序：OPEN_ROLL → LOCK_DIE → REROLL → WAIVE_REROLL → REVOKE_WAIVE → REROLL
- 复原后继续最后重掷的终态：实际 [2,2,3,3,3]，预言机 [2,2,3,3,3]
- 最终锁骰格：[{"slotId":"d2","index":2,"lockIdentity":"d2","face":3,"ownerPlayerId":"P1","ownerName":"玩家一","lockedSeq":2,"publicTick":2,"publicAt":"T+0002"}]
