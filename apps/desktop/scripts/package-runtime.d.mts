export interface PackagingContext {
  appOutDir: string;
  arch: number;
  electronPlatformName: string;
}

export function installRuntime(staging: string, runtimePackage: string): Promise<void>;
export default function packageRuntime(context: PackagingContext): Promise<void>;
