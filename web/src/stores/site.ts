import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { fetchSiteConfig, type SiteFooterLink } from '../api/client'

const DEFAULT_TITLE = '你的文件，\n放在自己的服务器。'
const DEFAULT_SUBTITLE = '自托管网盘 · 数据始终在你自己手里。支持离线下载、分享、组空间与媒体播放。'

/**
 * Public, anonymous site branding (M6.8).
 *
 * Loaded once per page load; failures are silent and the built-in defaults are
 * shown, so a broken settings row can never block login.
 */
export const useSiteStore = defineStore('site', () => {
  const loaded = ref(false)
  const siteName = ref('Carp')
  const logoURL = ref('')
  const loginTitle = ref(DEFAULT_TITLE)
  const loginSubtitle = ref(DEFAULT_SUBTITLE)
  const footerText = ref('')
  /** Per-route label (我的文件/分享/登录…), joined with the site name. */
  const pageTitle = ref('')
  const footerLinks = ref<SiteFooterLink[]>([])
  const avatarGifEnabled = ref(true)
  const avatarGifMaxBytes = ref(2 * 1024 * 1024)

  const hasLogo = computed(() => logoURL.value !== '')
  const titleLines = computed(() => loginTitle.value.split('\n').filter((line) => line.trim() !== ''))
  const hasFooter = computed(() => footerText.value.trim() !== '' || footerLinks.value.length > 0)
  const documentTitle = computed(() => (pageTitle.value ? `${pageTitle.value} · ${siteName.value}` : siteName.value))

  let pending: Promise<void> | null = null

  /**
   * Hydrate the first render from the server-injected boot snapshot. Returns
   * false for an incomplete snapshot so callers keep the normal API fallback.
   */
  function hydrate(boot: SiteBoot | null | undefined): boolean {
    if (
      !boot ||
      typeof boot.site_name !== 'string' ||
      typeof boot.logo_url !== 'string' ||
      typeof boot.login_title !== 'string' ||
      typeof boot.login_subtitle !== 'string' ||
      typeof boot.footer_text !== 'string' ||
      !Array.isArray(boot.footer_links) ||
      typeof boot.avatar_gif_enabled !== 'boolean' ||
      typeof boot.avatar_gif_max_bytes !== 'number' ||
      boot.avatar_gif_max_bytes <= 0 ||
      typeof boot.page_title !== 'string'
    ) {
      return false
    }
    siteName.value = boot.site_name || 'Carp'
    logoURL.value = boot.logo_url || ''
    loginTitle.value = boot.login_title || DEFAULT_TITLE
    loginSubtitle.value = boot.login_subtitle || DEFAULT_SUBTITLE
    footerText.value = boot.footer_text || ''
    footerLinks.value = boot.footer_links
    avatarGifEnabled.value = boot.avatar_gif_enabled
    avatarGifMaxBytes.value = boot.avatar_gif_max_bytes
    pageTitle.value = boot.page_title
    loaded.value = true
    applyFavicon()
    applyTitle()
    return true
  }

  /** Fetch the public config; safe to call from every entry point. */
  function ensure(): Promise<void> {
    if (loaded.value) return Promise.resolve()
    if (pending) return pending
    pending = (async () => {
      try {
        const cfg = await fetchSiteConfig()
        siteName.value = cfg.site_name || 'Carp'
        logoURL.value = cfg.logo_url || ''
        loginTitle.value = cfg.login.title || DEFAULT_TITLE
        loginSubtitle.value = cfg.login.subtitle || DEFAULT_SUBTITLE
        footerText.value = cfg.footer?.text || ''
        footerLinks.value = Array.isArray(cfg.footer?.links) ? cfg.footer.links : []
        avatarGifEnabled.value = typeof cfg.avatar_gif_enabled === 'boolean' ? cfg.avatar_gif_enabled : true
        avatarGifMaxBytes.value =
          typeof cfg.avatar_gif_max_bytes === 'number' && cfg.avatar_gif_max_bytes > 0
            ? cfg.avatar_gif_max_bytes
            : 2 * 1024 * 1024
        applyFavicon()
        applyTitle()
      } catch {
        // Defaults stay in place.
      } finally {
        loaded.value = true
        pending = null
      }
    })()
    return pending
  }

  /** Re-read after the root administrator saves the branding form. */
  async function refresh(): Promise<void> {
    loaded.value = false
    await ensure()
  }

  function applyFavicon(): void {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (link) link.href = logoURL.value || '/favicon.svg'
    const touch = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')
    if (touch) touch.href = logoURL.value || '/favicon.svg'
  }

  function applyTitle(): void {
    document.title = documentTitle.value
    const ogName = document.querySelector<HTMLMetaElement>('meta[property="og:site_name"]')
    if (ogName) ogName.content = siteName.value
    const ogTitle = document.querySelector<HTMLMetaElement>('meta[property="og:title"]')
    if (ogTitle) ogTitle.content = documentTitle.value
  }

  /** Called by the router and by pages that own a dynamic title (share name). */
  function setPageTitle(title: string): void {
    pageTitle.value = title
    applyTitle()
  }

  // Site name / page title can change after the admin saves branding.
  watch([siteName, pageTitle], applyTitle)

  return {
    loaded,
    siteName,
    logoURL,
    hasLogo,
    loginTitle,
    loginSubtitle,
    titleLines,
    footerText,
    footerLinks,
    pageTitle,
    documentTitle,
    hasFooter,
    avatarGifEnabled,
    avatarGifMaxBytes,
    hydrate,
    ensure,
    refresh,
    setPageTitle,
  }
})
