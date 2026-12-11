import { Navigate } from 'react-router'
import { useWizard } from '../../layout/WizardLayout'

/** /projects/:projectId/setup — на шаг, с которого продолжать; всё пройдено — в сводку */
export function WizardResume() {
  const { wizard } = useWizard()
  if (!wizard) {
    return null
  }
  return wizard.current ? (
    <Navigate to={wizard.current} replace />
  ) : (
    <Navigate to={`/projects/${String(wizard.projectId)}/summary`} replace />
  )
}
