import { reconstructTextractLines } from "../utils/textractLines";
// services/textractService.ts
import {
  TextractClient,
  DetectDocumentTextCommand,
} from '@aws-sdk/client-textract';
import { readFile } from 'fs/promises';
import { awsConfig } from '../configs/aws';

const client = new TextractClient({ region: awsConfig.region }); // choose your region

export async function extractTextFromImage(imagePath: string): Promise<string[]> {
  return extractTextFromBuffer(await readFile(imagePath));
}

export async function extractTextFromBuffer(imageBytes: Uint8Array, signal?: AbortSignal): Promise<string[]> {
  const command = new DetectDocumentTextCommand({
    Document: { Bytes: imageBytes },
  });

  const response = await (signal ? client.send(command, { abortSignal: signal }) : client.send(command));

  return reconstructTextractLines(response.Blocks ?? []);
}
