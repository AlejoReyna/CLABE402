import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import type { GiftEmailNotifier, GiftEmailPayload } from "../ports/services.js";

export interface LambdaInvoker {
  send(command: InvokeCommand): Promise<{ StatusCode?: number; FunctionError?: string }>;
}

/** Triggers the gift-certificate email Lambda asynchronously (InvocationType: Event). */
export class LambdaGiftEmailAdapter implements GiftEmailNotifier {
  private readonly client: LambdaInvoker;

  constructor(
    private readonly functionName: string,
    region: string,
    client?: LambdaInvoker,
    credentials?: { accessKeyId: string; secretAccessKey: string },
  ) {
    this.client = client ?? new LambdaClient({ region, credentials });
  }

  async sendGiftCertificate(payload: GiftEmailPayload): Promise<boolean> {
    const response = await this.client.send(
      new InvokeCommand({
        FunctionName: this.functionName,
        InvocationType: "Event",
        Payload: new TextEncoder().encode(JSON.stringify(payload)),
      }),
    );
    return !response.FunctionError && response.StatusCode !== undefined
      && response.StatusCode >= 200 && response.StatusCode < 300;
  }
}
