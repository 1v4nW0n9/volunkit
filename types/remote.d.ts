// Only the WeChat surface used by the remote adapter. Device compatibility
// still requires testing with the actual base library.
declare const wx: {
  cloud: {
    init(options: { env: string }): void
    callFunction(options: {
      name: 'volunkit'
      data: object
    }): Promise<{
      result: { ok: boolean; code?: string; download?: object; index?: number; content?: string }
    }>
  }
  getStorageSync(key: string): unknown
  setStorageSync(key: string, value: unknown): void
}
