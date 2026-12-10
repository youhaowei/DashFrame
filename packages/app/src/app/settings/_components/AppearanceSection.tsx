import { ThemePanel } from "@wystack/ui-react/views";

import { SettingsSection } from "./SettingsSection";

/** Theme mode and style preset, stdui's own controls, stored per device. */
export function AppearanceSection() {
  return (
    <SettingsSection
      id="appearance"
      title="Appearance"
      description="How DashFrame looks on this device."
    >
      {/* Restyled to Direction A in globals.css (.appearance-panel). */}
      <div className="appearance-panel">
        <ThemePanel isOpen inline />
      </div>
    </SettingsSection>
  );
}
