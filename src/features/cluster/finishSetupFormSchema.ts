import { defaultClusterUsername } from '@/config/constants';
import { AddUserFormSchema } from '@/integrations/api/instance/auth/addUserFormSchema';

/** `HDB_ADMIN` is the setup account wherever a temporary password is used, so it is the first name an attacker tries. */
export const FinishSetupFormSchema = AddUserFormSchema.refine(
	({ username }) => username.trim().toUpperCase() !== defaultClusterUsername,
	{ error: `${defaultClusterUsername} can't be used. Choose another username.`, path: ['username'] },
);
