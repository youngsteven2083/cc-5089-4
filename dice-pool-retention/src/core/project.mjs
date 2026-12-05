// 项目文件与记录存储：把参考输入、独立预期、实际锁骰格与断言报告固化为
// 可保存/可重开的“骰池保留项目文件”。浏览器用 localStorage 适配器，
// Node 断言用内存适配器，两条路径共用同一套存取与恢复逻辑。

export const PROJECT_KIND = 'dice-pool-retention-project';
export const PROJECT_VERSION = 1;
export const STORAGE_KEY = 'dice-pool-retention.project.v1';

export function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
    _map: map,
  };
}

export function createLocalStorageAdapter(ls) {
  if (!ls) throw new Error('localStorage 不可用');
  return {
    getItem: (k) => ls.getItem(k),
    setItem: (k, v) => ls.setItem(k, v),
    removeItem: (k) => ls.removeItem(k),
  };
}

export function buildProjectFile({ records = [], selectedRecordId = null, source = 'verify' } = {}) {
  const now = new Date();
  return {
    kind: PROJECT_KIND,
    schema: `${PROJECT_KIND}/v${PROJECT_VERSION}`,
    version: PROJECT_VERSION,
    savedAt: now.toISOString(),
    savedAtLogical: `T+${now.getTime()}`,
    source,
    selectedRecordId: selectedRecordId ?? records[0]?.id ?? null,
    records: records.map((r) => ({ ...r })),
  };
}

export function parseProjectFile(text) {
  const data = typeof text === 'string' ? JSON.parse(text) : text;
  if (!data || data.kind !== PROJECT_KIND) {
    throw new Error('不是骰池保留项目文件（kind 不匹配）');
  }
  if (!Array.isArray(data.records)) throw new Error('项目文件缺少 records');
  return data;
}

// 记录仓库：持久化整个项目 JSON，维护“所选记录”。
export function createRecordStore(storage, key = STORAGE_KEY) {
  let project = load();

  function load() {
    const raw = storage.getItem(key);
    if (!raw) {
      return buildProjectFile({ records: [], selectedRecordId: null, source: 'empty' });
    }
    try {
      return parseProjectFile(raw);
    } catch {
      return buildProjectFile({ records: [], selectedRecordId: null, source: 'corrupt-reset' });
    }
  }

  function persist() {
    storage.setItem(key, JSON.stringify(project));
  }

  return {
    key,
    get project() {
      return project;
    },
    records() {
      return project.records.map((r) => ({ ...r }));
    },
    getRecord(id) {
      const r = project.records.find((x) => x.id === id);
      return r ? { ...r } : null;
    },
    selectedId() {
      return project.selectedRecordId;
    },
    getSelected() {
      return this.getRecord(project.selectedRecordId);
    },
    upsertRecord(record) {
      if (!record || !record.id) throw new Error('记录必须包含 id');
      const idx = project.records.findIndex((r) => r.id === record.id);
      if (idx >= 0) project.records[idx] = { ...project.records[idx], ...record };
      else project.records.push({ ...record });
      if (!project.selectedRecordId) project.selectedRecordId = record.id;
      persist();
      return this.getRecord(record.id);
    },
    selectRecord(id) {
      if (!project.records.some((r) => r.id === id)) throw new Error(`未知记录: ${id}`);
      project.selectedRecordId = id;
      persist();
      return this.getSelected();
    },
    replaceProject(file) {
      const parsed = parseProjectFile(file);
      project = { ...parsed };
      if (!project.selectedRecordId && project.records.length) {
        project.selectedRecordId = project.records[0].id;
      }
      persist();
      return this.project;
    },
    mergeSeedProject(file) {
      // 首次打开桌面时把随项目附带的场景文件并入本地仓库（按 id 覆盖种子记录）。
      const parsed = parseProjectFile(file);
      for (const rec of parsed.records) this.upsertRecord(rec);
      // 已有所选记录（含用户在重开前切换过的记录）时保留它；否则采用项目文件的选择。
      if (!project.selectedRecordId && parsed.selectedRecordId && project.records.some((r) => r.id === parsed.selectedRecordId)) {
        project.selectedRecordId = parsed.selectedRecordId;
        persist();
      }
      return this.project;
    },
    exportJson() {
      return JSON.stringify(buildProjectFile({
        records: project.records,
        selectedRecordId: project.selectedRecordId,
        source: 'desktop-export',
      }), null, 2);
    },
    reset() {
      project = buildProjectFile({ records: [], selectedRecordId: null, source: 'reset' });
      persist();
    },
  };
}

// 从一条项目记录确定性地“再取一次锁骰格”：重放其参考输入并当场读出。
export function refetchLockedCells(record, runReference) {
  const result = runReference(record.referenceInput);
  return {
    recordId: record.id,
    refetchedAt: new Date().toISOString(),
    lockCells: result.lockCells,
    finalFaces: result.finalFaces,
    rng: result.rng,
    replayOk: result.steps.every((s) => s.ok || s.code === 'LOCK_STATE_UNCHANGED'),
  };
}
