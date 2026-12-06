import type { InsulinCatalog } from './types'

/** 默认胰岛素目录（参数见 spec §8.1；用户可在设置中微调） */
export const INSULINS: InsulinCatalog = {
  aspart: { id: 'aspart', name: '门冬胰岛素', brands: '诺和锐', role: 'bolus', family: 'rapid', model: { type: 'exponential', tp: 75, td: 300 } },
  lispro: { id: 'lispro', name: '赖脯胰岛素', brands: '优泌乐', role: 'bolus', family: 'rapid', model: { type: 'exponential', tp: 75, td: 300 } },
  glulisine: { id: 'glulisine', name: '谷赖胰岛素', brands: '艾倍得', role: 'bolus', family: 'rapid', model: { type: 'exponential', tp: 65, td: 300 } },
  fasterAspart: { id: 'fasterAspart', name: '超速效门冬胰岛素', brands: '', role: 'bolus', family: 'rapid', model: { type: 'exponential', tp: 55, td: 300 } },
  regular: { id: 'regular', name: '常规人胰岛素 R', brands: '诺和灵R、优泌林R、甘舒霖R', role: 'bolus', family: 'regular', model: { type: 'exponential', tp: 150, td: 420 } },
  nph: { id: 'nph', name: '中效 NPH', brands: '诺和灵N', role: 'basal', family: 'intermediate', model: { type: 'exponential', tp: 360, td: 900 } },
  detemir: { id: 'detemir', name: '地特胰岛素', brands: '诺和平', role: 'basal', family: 'intermediate', model: { type: 'exponential', tp: 420, td: 1200 } },
  glargineU100: { id: 'glargineU100', name: '甘精胰岛素 U100', brands: '来得时、长秀霖', role: 'basal', family: 'long', model: { type: 'trapezoid', r: 180, p: 1440, e: 1620 } },
  glargineU300: { id: 'glargineU300', name: '甘精胰岛素 U300', brands: '来优时', role: 'basal', family: 'long', model: { type: 'trapezoid', r: 360, p: 1440, e: 1800 } },
  degludec: { id: 'degludec', name: '德谷胰岛素', brands: '诺和达', role: 'basal', family: 'long', model: { type: 'trapezoid', r: 1080, p: 1440, e: 2520 } },
}
