import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
// 字型隨遊戲打包（照抄 ElondiaRPG）：內文 Noto Serif TC，敘事正文霞鶩文楷 TC
import '@fontsource/noto-serif-tc/400.css'
import '@fontsource/noto-serif-tc/700.css'
import '@fontsource/lxgw-wenkai-tc/400.css'
import '@fontsource/lxgw-wenkai-tc/700.css'
import './style.css'

const app = createApp(App)
app.use(createPinia())
app.mount('#app')
