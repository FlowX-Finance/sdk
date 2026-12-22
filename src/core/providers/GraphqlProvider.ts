import { CONFIGS } from '../../universal-router';
import { NETWORK } from '../constants';

export interface GraphqlClientConfig {
  headers?: Record<string, string>;
  fetch?: typeof fetch;
}

/** Minimal fetch-based GraphQL client (replaces graphql-request). */
export class FetchGraphQLClient {
  constructor(
    public readonly url: string,
    private readonly config: GraphqlClientConfig = {}
  ) {}

  async request<T = any>(
    query: string,
    variables?: Record<string, unknown>
  ): Promise<T> {
    const doFetch = this.config.fetch ?? fetch;
    const res = await doFetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.config.headers },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) {
      throw new Error(`GraphQL HTTP ${res.status}: ${await res.text()}`);
    }
    const body = (await res.json()) as { data?: T; errors?: { message: string }[] };
    if (body.errors?.length) {
      throw new Error(`GraphQL error: ${body.errors.map((e) => e.message).join('; ')}`);
    }
    return body.data as T;
  }
}

/** Template tag identity (replaces graphql-request `gql`). */
export const gql = (strings: TemplateStringsArray, ...values: unknown[]): string =>
  strings.reduce((acc, s, i) => acc + s + (i < values.length ? String(values[i]) : ''), '');

export class GraphqlProvider {
  public readonly client!: FetchGraphQLClient;

  constructor(network: NETWORK = 'mainnet', config?: GraphqlClientConfig) {
    this.client = new FetchGraphQLClient(CONFIGS[network].graphql.baseURI, config);
  }
}
