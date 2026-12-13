import type { ExerciseKind } from '../engine/types'

/** 运动方式：按钮的顺序和叫法 */
export const EXERCISE_KINDS: readonly { kind: ExerciseKind; label: string }[] = [
  { kind: 'walk', label: '走路' },
  { kind: 'jog', label: '慢跑' },
  { kind: 'mop', label: '擦地' },
  { kind: 'elliptical', label: '椭圆机' },
]

export const EXERCISE_LABEL = Object.fromEntries(EXERCISE_KINDS.map(k => [k.kind, k.label])) as Record<ExerciseKind, string>
