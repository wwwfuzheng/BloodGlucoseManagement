<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { showConfirmDialog, showFailToast } from 'vant'
import { newId, useRepository } from '../../data/repo'
import type { Food, FoodCategory } from '../../data/schema'
import { useProfileStore } from '../../stores/profile'
import { msg, parse, saved } from './shared'

const store = useProfileStore()

// ---- 常吃主食 ----
const staples = computed(() => store.profile?.stapleFoodIds ?? [])
const stapleFoods = computed(() => store.allFoods.filter(f => staples.value.includes(f.id)))
const popup = ref(false)
const draft = ref<string[]>([])
const search = ref('')
const shown = computed(() => {
  const q = search.value.trim()
  // 已选的常吃食物（含旧的无分类自定义食物）也要列出，才能取消勾选
  const staplesOnly = store.allFoods.filter(f => f.category === '主食' || draft.value.includes(f.id) || staples.value.includes(f.id))
  return q === '' ? staplesOnly : staplesOnly.filter(f => f.name.includes(q) || (f.aliases ?? []).some(a => a.includes(q)))
})
function openPopup() { draft.value = [...staples.value]; search.value = ''; popup.value = true }
async function saveStaples(ids: string[]): Promise<boolean> {
  try { await store.updateProfile({ stapleFoodIds: ids }); return true } catch (e) { showFailToast(msg(e, '保存失败')); return false }
}
async function done() { if (await saveStaples(draft.value)) popup.value = false }

// ---- 自定义食物 ----
type Tier = Food['absorptionMin']
const TIERS: { v: Tier; label: string }[] = [
  { v: 60, label: '很快（约 1 小时）' }, { v: 120, label: '快（约 2 小时）' }, { v: 180, label: '中（约 3 小时）' }, { v: 270, label: '慢（约 4.5 小时）' },
]
const CATS: (FoodCategory | '其他')[] = ['快速升糖', '主食', '菜', '调料', '水果', '奶', '零食', '其他']
const food = reactive({ id: '', name: '', unit: '', carbs: '', grams: '', tier: 180 as Tier, cat: '其他' as FoodCategory | '其他', aliases: '' })
const editingFood = ref(false)
function resetFood() { Object.assign(food, { id: '', name: '', unit: '', carbs: '', grams: '', tier: 180, cat: '其他', aliases: '' }); editingFood.value = false }
function editFood(f: Food) {
  Object.assign(food, { id: f.id, name: f.name, unit: f.unit, carbs: String(f.carbsPerPortion), grams: f.gramsPerPortion === undefined ? '' : String(f.gramsPerPortion), tier: f.absorptionMin, cat: f.category ?? '其他', aliases: (f.aliases ?? []).join('、') })
  editingFood.value = true
}
function parseAliases(raw: string): string[] | undefined {
  const list = [...new Set(raw.split(/[\s,，、]+/).map(s => s.trim()).filter(Boolean))]
  return list.length ? list : undefined
}
async function saveFood() {
  const carbs = parse(food.carbs)
  if (food.name.trim() === '' || food.unit.trim() === '') { showFailToast('请填写食物名称和份量单位'); return }
  if (!(Number.isFinite(carbs) && carbs > 0)) { showFailToast('每份碳水必须大于 0'); return }
  const grams = food.grams.trim() === '' ? undefined : parse(food.grams)
  if (grams !== undefined && !(Number.isFinite(grams) && grams > 0)) { showFailToast('每份重量必须大于 0，不知道可以不填'); return }
  if (grams !== undefined && grams < carbs) { showFailToast('碳水不会比食物还重，请核对这两个数'); return }
  try {
    const existing = store.customFoods.find(f => f.id === food.id)
    const f: Food = {
      ...(existing ?? {}), id: existing ? existing.id : newId(), name: food.name.trim(), unit: food.unit.trim(),
      portionDesc: existing?.portionDesc ?? `每${food.unit.trim()}`, carbsPerPortion: carbs, absorptionMin: food.tier, builtin: false, gramsPerPortion: grams,
      category: food.cat === '其他' ? undefined : food.cat, aliases: parseAliases(food.aliases),
    }
    await useRepository().saveFood(f)
    await store.reloadFoods()
    resetFood()
    saved()
  } catch (e) { showFailToast(msg(e, '保存失败')) }
}
async function deleteFood(f: Food) {
  try { await showConfirmDialog({ title: '删除食物', message: `删除「${f.name}」？` }) } catch { return }
  try {
    await useRepository().deleteFood(f.id)
    if (store.profile?.stapleFoodIds.includes(f.id)) await saveStaples(store.profile.stapleFoodIds.filter(x => x !== f.id))
    await store.reloadFoods()
  } catch (e) { showFailToast(msg(e, '删除失败')) }
}
</script>

<template>
  <div class="sec">
    <h3>常吃主食</h3>
    <div class="tags">
      <van-tag v-for="f in stapleFoods" :key="f.id" size="large" type="primary" plain>{{ f.name }}</van-tag>
      <span v-if="stapleFoods.length === 0" class="muted">还没有选</span>
      <van-button size="small" @click="openPopup">修改</van-button>
    </div>
    <van-popup v-model:show="popup" round position="bottom" closeable close-icon-position="top-left">
      <div class="popup">
        <div class="popup-head">
          <span class="popup-title">常吃主食</span>
          <van-button type="primary" size="small" @click="done">完成</van-button>
        </div>
        <van-search v-model="search" placeholder="搜索食物" shape="round" />
        <div class="popup-list">
          <van-checkbox-group v-model="draft">
            <van-checkbox v-for="f in shown" :key="f.id" :name="f.id" shape="square" class="opt">{{ f.name }}</van-checkbox>
          </van-checkbox-group>
        </div>
      </div>
    </van-popup>
    <h3>自定义食物</h3>
    <van-cell v-for="f in store.customFoods" :key="f.id" :title="f.name" :label="`每${f.unit} ${f.carbsPerPortion} 克碳水${f.gramsPerPortion ? `，重 ${f.gramsPerPortion} 克` : ''}`">
      <van-button size="small" @click="editFood(f)">编辑</van-button>
      <van-button size="small" type="danger" @click="deleteFood(f)">删除</van-button>
    </van-cell>
    <p v-if="store.customFoods.length === 0">还没有自定义食物。内置食物不能修改。</p>
    <van-cell-group inset>
      <van-field v-model="food.name" name="food-name" label="名称" />
      <van-field v-model="food.unit" name="food-unit" label="份量单位" placeholder="如 个、碗" />
      <van-field v-model="food.carbs" name="food-carbs" label="每份碳水（克）" label-align="top" type="number" />
      <van-field v-model="food.grams" name="food-grams" label="每份多重（克，选填）" label-align="top" type="number" placeholder="填了以后，选食物时可以按克填" />
      <van-field name="food-category" label="分类">
        <template #input>
          <select v-model="food.cat" class="cat" aria-label="分类"><option v-for="c in CATS" :key="c" :value="c">{{ c }}</option></select>
        </template>
      </van-field>
      <van-field v-model="food.aliases" name="food-aliases" label="其他叫法" label-align="top" placeholder="用空格或逗号分隔，可不填" />
    </van-cell-group>
    <p class="muted">每份碳水和每份重量要按同一种称法，比如都按没煮的重量，或者都按煮好的。</p>
    <van-radio-group v-model="food.tier" direction="horizontal">
      <van-radio v-for="t in TIERS" :key="t.v" :name="t.v" class="opt">{{ t.label }}</van-radio>
    </van-radio-group>
    <div class="row">
      <van-button class="save" type="primary" @click="saveFood">{{ editingFood ? '保存修改' : '添加食物' }}</van-button>
      <van-button v-if="editingFood" @click="resetFood">取消编辑</van-button>
    </div>
  </div>
</template>

<style scoped>
.opt { padding: 10px 0; font-size: 16px; }
.cat { min-height: 44px; font-size: 16px; border: 0; background: none; color: var(--c-text); }
.save { margin-top: 12px; }
.row { display: flex; gap: 8px; margin-top: 12px; }
.tags { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.muted { color: var(--c-text-3); font-size: 16px; }
.popup { padding: 12px 16px 16px; }
.popup-head { display: flex; align-items: center; justify-content: space-between; min-height: 44px; padding-left: 36px; }
.popup-title { font-size: 16px; font-weight: 600; color: var(--c-text); }
.popup-list { max-height: 50vh; overflow-y: auto; }
h3 { margin: 16px 0 8px; font-size: 18px; }
</style>
