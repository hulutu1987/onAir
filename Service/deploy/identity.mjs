import {GoogleAuth} from 'google-auth-library'

// In a non-CI deployment, use the host's workload identity or ADC mounted by the operator.
// Never include ADC files in the image or make them available to mobile clients.
export async function serverIdentity() {
  const auth=new GoogleAuth({scopes:[
    'https://www.googleapis.com/auth/firebase.database',
    'https://www.googleapis.com/auth/userinfo.email'
  ]})
  return (await (await auth.getClient()).getAccessToken()).token
}
