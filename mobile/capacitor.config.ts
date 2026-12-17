import type { CapacitorConfig } from '@capacitor/cli'

const DEFAULT_SERVER_URL = 'https://ai-teacher-agent-1i9b.onrender.com'
const rawServerUrl = (process.env.CAP_SERVER_URL || DEFAULT_SERVER_URL).trim()
const serverUrl = rawServerUrl.replace(/\/+$/, '') || DEFAULT_SERVER_URL

function extractHostname(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return 'ai-teacher-agent-1i9b.onrender.com'
  }
}

const serverHost = extractHostname(serverUrl)
const isCleartext = serverUrl.startsWith('http://')

const config: CapacitorConfig = {
  appId: 'com.aiteacher.workbench',
  appName: 'AI私教工作台',
  webDir: 'www',
  backgroundColor: '#0B0C0E',
  server: {
    url: serverUrl,
    androidScheme: 'https',
    cleartext: isCleartext,
    errorPath: 'index.html',
    allowNavigation: [serverHost],
  },
  android: {
    backgroundColor: '#0B0C0E',
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
}

export default config
