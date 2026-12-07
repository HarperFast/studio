import { SchemaFile } from '@/features/instance/databases/functions/schemaRelationships';
import { SchemaFileLinks } from '@/features/instance/databases/hooks/useSchemaFileLinks';
import { Link } from '@tanstack/react-router';
import { FileCodeIcon } from 'lucide-react';
import { ComponentProps } from 'react';

/** A menu item's link to one declaring file. Menus wrap it with `asChild`, so it takes their props. */
export function SchemaFileLink({ links, schemaFile, ...props }: Omit<ComponentProps<'a'>, 'href'> & {
	links: SchemaFileLinks;
	schemaFile: SchemaFile;
}) {
	const path = `${schemaFile.project}/${schemaFile.file}`;
	return (
		<Link {...props} to={links.applicationsPath} search={{ open: path }}>
			<FileCodeIcon />
			{links.label}
			{links.files.length > 1 && (
				<>
					{' '}
					<span className="ml-auto pl-2 text-xs text-muted-foreground">{path}</span>
				</>
			)}
		</Link>
	);
}
