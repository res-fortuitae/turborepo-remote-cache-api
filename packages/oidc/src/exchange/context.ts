export interface ExchangeContext {
  readonly ip: string;
  readonly userAgent: string;
  readonly requestId: string;
  readonly dpop?: { readonly proof: string; readonly pathname: string };
}
