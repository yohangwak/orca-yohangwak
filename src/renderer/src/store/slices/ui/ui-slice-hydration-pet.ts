import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { PET_SIZE_DEFAULT, PET_SIZE_MAX, PET_SIZE_MIN } from '../../../../../shared/pets/pet-types'
import { DEFAULT_PET_ID, isBundledPetId } from '../../../components/pet/pet-model-ids'
import type { UISlice } from './ui-slice-contract'
import { clampPetSize } from './ui-slice-hydration-sanitizers'

export function hydratePetState(
  ui: PersistedUIState
): Pick<UISlice, 'petVisible' | 'petSize' | 'customPets' | 'petId'> {
  // Why: pre-rename builds used sidekick* keys; read as fallback only so new pet* writes win after upgrade.
  const customPets = Array.isArray(ui.customPets)
    ? ui.customPets
    : Array.isArray(ui.customSidekicks)
      ? ui.customSidekicks
      : []
  const rawPetId = ui.petId ?? ui.sidekickId
  // Why: fall back to default when the persisted id is unknown (e.g. custom pet removed elsewhere) so the overlay renders.
  const petId =
    typeof rawPetId === 'string' &&
    (isBundledPetId(rawPetId) || customPets.some((m) => m.id === rawPetId))
      ? rawPetId
      : DEFAULT_PET_ID
  return {
    // Why: default true so existing users see the pet on first enabling the flag; only an explicit Hide persists false.
    petVisible: ui.petVisible ?? ui.sidekickVisible ?? true,
    petSize: clampPetSize(ui.petSize ?? ui.sidekickSize ?? PET_SIZE_DEFAULT, {
      min: PET_SIZE_MIN,
      max: PET_SIZE_MAX,
      fallback: PET_SIZE_DEFAULT
    }),
    customPets,
    petId
  }
}
