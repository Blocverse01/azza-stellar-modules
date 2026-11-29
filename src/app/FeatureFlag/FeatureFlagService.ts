import { FeatureFlagKey } from '@/app/FeatureFlag/feature-flag-schema';
import { readFeatureFlag } from '@/app/FeatureFlag/flag-cache';

class FeatureFlagService {
    public static async isFeatureEnabled(featureKey: FeatureFlagKey): Promise<boolean> {
        return readFeatureFlag(featureKey);
    }
}

export default FeatureFlagService;
