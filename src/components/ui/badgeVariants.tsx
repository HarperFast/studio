import { cva } from 'class-variance-authority';

export const badgeVariants = cva(
	'inline-flex items-center justify-center rounded-md border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive transition-[color,box-shadow] overflow-auto',
	{
		variants: {
			variant: {
				default:
					'border-primary bg-primary/40 text-foreground [a&]:hover:bg-primary/90 [a&]:hover:text-primary-foreground',
				secondary: 'border-secondary bg-secondary/40 text-secondary-foreground [a&]:hover:bg-secondary/90',
				warning: 'border-yellow bg-yellow/40 text-foreground [a&]:hover:bg-yellow/90',
				success: 'border-green bg-green/40 text-foreground [a&]:hover:bg-green/90',
				destructive:
					'border-transparent bg-red-600 text-white [a&]:hover:bg-red-700 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40',
				outline: 'text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground',
			},
		},
		defaultVariants: {
			variant: 'default',
		},
	},
);
