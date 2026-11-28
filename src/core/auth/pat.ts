import { AuthProvider, TokenOptions } from './types';

/** A personal access token supplied by the user and kept in VS Code SecretStorage. */
export class PatAuth implements AuthProvider {
  readonly summary: string;

  constructor(
    readonly host: string,
    private readonly token: string,
    label = 'personal access token',
  ) {
    this.summary = label;
  }

  async getToken(_options?: TokenOptions): Promise<string> {
    return this.token;
  }
}
