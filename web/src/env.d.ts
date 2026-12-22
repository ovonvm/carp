/// <reference types="vite/client" />

declare const __APP_VERSION__: string

interface SiteBoot {
  site_name: string
  logo_url: string
  title: string
  page_title: string
  favicon: string
  footer_text: string
  footer_links: { label: string; url: string }[]
  theme?: string
  login_title: string
  login_subtitle: string
  avatar_gif_enabled: boolean
  avatar_gif_max_bytes: number
}

interface Window {
  __SITE_BOOT__?: SiteBoot | null
}
