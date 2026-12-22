import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { router } from './router'
import { useSiteStore } from './stores/site'
import './styles/tokens.css'
import './styles/base.css'
import { initTheme } from './lib/theme'

initTheme()

const app = createApp(App)

const pinia = createPinia()
app.use(pinia)
// Use the server-rendered branding before the router guard runs its first
// title update. A failed/partial snapshot falls through to site.ensure().
useSiteStore(pinia).hydrate(window.__SITE_BOOT__)
app.use(router)

app.mount('#app')
