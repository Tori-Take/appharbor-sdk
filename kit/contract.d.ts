/** `.appharbor/` の4ファイル（PLATFORM.md / RULES.md / SDK-API.ts / SDK-TYPES.ts）の中身を返す */
export declare function buildContractFiles(root?: string): { version: string, files: Record<string, string> }
/** `<cartridgeDir>/.appharbor/` に4ファイルを書く */
export declare function writeContract(cartridgeDir: string, root?: string): { version: string, written: string[] }
