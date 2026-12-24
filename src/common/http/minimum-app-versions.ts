/** The phones the version gate knows, as `platform` is coded everywhere: 1 Android, 2 iOS. */
export type AppPlatform = 1 | 2;

export interface MinimumAppVersion {
  /** `major.minor.patch`: anything older must be updated before it can call the API. */
  minimumVersion: string;
  /** Where the current build is downloaded from. */
  updateUrl: string;
}

/**
 * The oldest version of the mobile app that may still call the API (API design 5.2). Super Admin keeps it
 * (PLT-58); the version gate asks on every mobile call.
 */
export abstract class MinimumAppVersions {
  /** Null while no update is forced on the platform. */
  abstract find(platform: AppPlatform): Promise<MinimumAppVersion | null>;
}
