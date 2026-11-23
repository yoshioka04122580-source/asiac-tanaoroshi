// 窓口の住所とログイン用のクライアント ID。どちらも秘密ではない（公開されても困らない前提で作っている）。
// 合言葉・鍵・パスワードは、ここに絶対に書かない。
export const CONFIG = {
  endpoint: "https://script.google.com/macros/s/AKfycbwkCRMDLFEzi7v8GMT5Wa9JjUS1COXMtvP3dyD80FKKfuyOlmK2zui6KRj1O8VxljSA/exec",   // Apps Script の Web アプリの住所（https://script.google.com/macros/s/…/exec）
  clientId: "",   // Google Cloud の OAuth クライアント ID（…apps.googleusercontent.com）
  devLogin: false,
};
