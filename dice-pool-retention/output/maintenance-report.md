# 骰池保留维护核查报告

生成时间：2026-12-05T09:56:40.850Z

## 1. 穷举概率（6^5=7776 个有序骰池）与并列最高分

- 并列最高分骰池：1380/7776
  - threeKind + chance：1230 个
  - threeKind + fourKind + chance：150 个

| 组合 | 命中 | 概率 | 期望分 |
| --- | ---: | ---: | ---: |
| ones | 4651 | 0.598122 | 0.8333 |
| twos | 4651 | 0.598122 | 1.6667 |
| threes | 4651 | 0.598122 | 2.5 |
| fours | 4651 | 0.598122 | 3.3333 |
| fives | 4651 | 0.598122 | 4.1667 |
| sixes | 4651 | 0.598122 | 5 |
| threeKind | 1656 | 0.212963 | 3.7269 |
| fourKind | 156 | 0.020062 | 0.3511 |
| fullHouse | 300 | 0.03858 | 0.9645 |
| smallStraight | 1200 | 0.154321 | 4.6296 |
| largeStraight | 240 | 0.030864 | 1.2346 |
| yahtzee | 6 | 0.000772 | 0.0386 |
| chance | 7776 | 1 | 17.5 |

### 组合例题校正

- OK ex-yahtzee：最高分组合 [yahtzee]
- OK ex-full-house：最高分组合 [fullHouse]
- OK ex-large-straight：最高分组合 [largeStraight]
- OK ex-small-straight：最高分组合 [smallStraight]
- OK ex-four-kind：最高分组合 [threeKind、fourKind、chance]
- OK ex-three-kind-tie：最高分组合 [threeKind、fourKind、chance]
- OK ex-chance：最高分组合 [chance]
- STALE（预期被校正） ex-stale-probability：最高分组合 [fullHouse]；概率陈旧：例题写 0.05，穷举校正为 0.038580（300/7776）；期望分陈旧：例题写 1.25，穷举校正为 0.9645

## 2. 可执行配方双策略核验

| 配方 | 总判定 | 位图 | 身份重放 | 位图盲区 | 陈旧引用 |
| --- | --- | --- | --- | --- | ---: |
| recipe-misbound-twin | 失败 | 过 | 拦 | 是 | 1 |
| recipe-missing-fields-repaired | 通过 | 过 | 过 | 否 | 0 |
| recipe-missing-fields | 失败 | — | 形状缺失 | 否 | 0 |
| recipe-sameface-lock-A | 通过 | 过 | 过 | 否 | 0 |
| recipe-sameface-lock-B | 通过 | 过 | 过 | 否 | 0 |
| recipe-stale-reference | 失败 | 过 | 拦 | 是 | 3 |
| recipe-twin-face-A | 通过 | 过 | 过 | 否 | 0 |
| recipe-twin-face-B | 通过 | 过 | 过 | 否 | 0 |
| recipe-two-locked | 通过 | 过 | 过 | 否 | 0 |

### 同面不同锁位与错绑实证

- 孪生配方终面多集合相同：true；重掷建议不同：true
- 错绑样例：位图编译 拦截，身份重放失败并报：锁位身份错绑：重放锁定 [2]，配方位图 [0]；重掷建议错绑：重放未锁槽位 [0,1,3,4]，配方声称 [1,2,3,4]；陈旧引用：期望锁骰格 d0 在重放中不存在（[{"slotId":"d2","face":2}]）；引用的锁骰格 d0 已不存在（可能解锁动作未同步到配方）

## 3. 策略实测选型

- 锁位图编译平均 2110.9 ns/次，身份重放平均 25726.9 ns/次（14.45×）
- 选定：**identity-replay** 为权威核验，锁位图仅作 快速预筛
- 依据：锁位图编译无法区分同面不同锁位的身份错绑；身份重放按 d0..d4 核验面值稳定与可消耗次数，实测虽慢一个数量级以上，小骰池单次仍为微秒级，故选其为权威核验，位图仅作快速预筛。

