import type { ObjectDirective } from 'vue'

// Vant 把 aria-label 放在外层 group，内部的两个图标按钮和输入框还需要各自的读屏名称。
function labelControls(el: HTMLElement, { value }: { value: string }) {
  el.querySelector('.van-stepper__minus')?.setAttribute('aria-label', '减少' + value)
  el.querySelector('input')?.setAttribute('aria-label', value)
  el.querySelector('.van-stepper__plus')?.setAttribute('aria-label', '增加' + value)
}

export const vStepperLabel: ObjectDirective<HTMLElement, string> = {
  mounted: labelControls,
  updated(el, binding) {
    if (binding.value !== binding.oldValue) labelControls(el, binding)
  },
}
