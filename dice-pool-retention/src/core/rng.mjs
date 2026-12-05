// 确定性骰盅随机源：32 位 LCG（Numerical Recipes 常数）。
// 规范与 tools/oracle.py 的独立 Python 实现逐位一致：
//   state = (state * 1664525 + 1013904223) mod 2^32
//   face  = 1 + floor(state * 6 / 2^32)
// 只有真正执行掷骰动作时才会推进状态；任何“预览/预生成”都不允许调用。

export const LCG_MUL = 1664525;
export const LCG_INC = 1013904223;
export const MOD32 = 0x100000000;
export const DICE_FACES = 6;

export function normalizeSeed(seed) {
  const n = Number.isInteger(seed) ? seed : Number(seed);
  if (!Number.isFinite(n)) throw new TypeError(`非法种子: ${seed}`);
  return (n >>> 0) >>> 0;
}

export function nextState(state) {
  return (state * LCG_MUL + LCG_INC) >>> 0;
}

export function faceOfState(state) {
  return 1 + Math.floor((state * DICE_FACES) / MOD32);
}

export function createRng(seed) {
  let state = normalizeSeed(seed);
  let draws = 0;
  return {
    get seed() {
      return normalizeSeed(seed);
    },
    get state() {
      return state;
    },
    get draws() {
      return draws;
    },
    nextState() {
      state = nextState(state);
      draws += 1;
      return state;
    },
    drawFace() {
      return faceOfState(this.nextState());
    },
    snapshot() {
      return { state, draws };
    },
    restore(snapshot) {
      if (!snapshot || !Number.isInteger(snapshot.state) || !Number.isInteger(snapshot.draws)) {
        throw new TypeError('非法 RNG 快照');
      }
      state = snapshot.state >>> 0;
      draws = snapshot.draws;
    },
  };
}
