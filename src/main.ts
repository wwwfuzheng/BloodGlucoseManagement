import { createApp } from 'vue'
import { createPinia } from 'pinia'
import Vant from 'vant'
import 'vant/lib/index.css'
import './style.css'
import App from './App.vue'
import { createAppRouter } from './router'
import { AppDB } from './data/db'
import { DexieRepository, setRepository } from './data/repo'

setRepository(new DexieRepository(new AppDB()))
createApp(App).use(createPinia()).use(createAppRouter()).use(Vant).mount('#app')
