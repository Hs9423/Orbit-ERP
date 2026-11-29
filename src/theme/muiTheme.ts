import { createTheme, alpha, type Theme } from '@mui/material/styles';

export function buildOrbitMuiTheme(mode: 'light' | 'dark'): Theme {
  const isDark = mode === 'dark';

  const primaryMain = isDark ? '#df6b9e' : '#8f2858';
  const primaryDark = isDark ? '#c95287' : '#701d44';
  const secondaryMain = isDark ? '#d9ae62' : '#9a6e28';
  const bgDefault = isDark ? '#0e1117' : '#f4f5f8';
  const bgPaper = isDark ? '#161b24' : '#ffffff';
  const textPrimary = isDark ? '#f1f3f8' : '#181c26';
  const textSecondary = isDark ? '#9aa2b2' : '#646b7a';
  const divider = isDark ? '#28303f' : '#e3e6ee';

  return createTheme({
    palette: {
      mode,
      primary: {
        main: primaryMain,
        dark: primaryDark,
        contrastText: isDark ? '#14080e' : '#ffffff',
      },
      secondary: {
        main: secondaryMain,
        contrastText: '#ffffff',
      },
      background: {
        default: bgDefault,
        paper: bgPaper,
      },
      text: {
        primary: textPrimary,
        secondary: textSecondary,
      },
      divider,
      success: {
        main: isDark ? '#34d399' : '#15803d',
      },
      warning: {
        main: isDark ? '#fbbf24' : '#b45309',
      },
      error: {
        main: isDark ? '#f87171' : '#dc2626',
      },
    },
    shape: {
      borderRadius: 12,
    },
    typography: {
      fontFamily: "'DM Sans', system-ui, -apple-system, sans-serif",
      h1: {
        fontFamily: "'Plus Jakarta Sans', 'DM Sans', system-ui, sans-serif",
        fontWeight: 800,
        letterSpacing: '-0.02em',
      },
      h2: {
        fontFamily: "'Plus Jakarta Sans', 'DM Sans', system-ui, sans-serif",
        fontWeight: 700,
        letterSpacing: '-0.015em',
      },
      h3: {
        fontFamily: "'Plus Jakarta Sans', 'DM Sans', system-ui, sans-serif",
        fontWeight: 700,
      },
      h4: {
        fontFamily: "'Plus Jakarta Sans', 'DM Sans', system-ui, sans-serif",
        fontWeight: 700,
      },
      h5: {
        fontFamily: "'Plus Jakarta Sans', 'DM Sans', system-ui, sans-serif",
        fontWeight: 700,
      },
      h6: {
        fontFamily: "'Plus Jakarta Sans', 'DM Sans', system-ui, sans-serif",
        fontWeight: 700,
      },
      button: {
        textTransform: 'none',
        fontWeight: 700,
      },
    },
    components: {
      MuiPaper: {
        defaultProps: {
          elevation: 0,
        },
        styleOverrides: {
          root: {
            backgroundImage: 'none',
            borderColor: divider,
          },
          outlined: {
            borderColor: divider,
          },
        },
      },
      MuiCard: {
        defaultProps: {
          variant: 'outlined',
        },
        styleOverrides: {
          root: {
            borderRadius: 16,
            borderColor: divider,
            transition: 'border-color 180ms ease, box-shadow 180ms ease, transform 180ms ease',
          },
        },
      },
      MuiButton: {
        styleOverrides: {
          root: {
            borderRadius: 10,
            fontWeight: 700,
            boxShadow: 'none',
            '&:hover': {
              boxShadow: 'none',
            },
          },
          contained: {
            '&.MuiButton-containedPrimary': {
              background: `linear-gradient(135deg, ${primaryMain} 0%, ${primaryDark} 100%)`,
            },
          },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: {
            borderRadius: 8,
            fontWeight: 700,
          },
        },
      },
      MuiListItemButton: {
        styleOverrides: {
          root: {
            borderRadius: 10,
            marginBottom: 2,
            '&.Mui-selected': {
              backgroundColor: alpha(primaryMain, isDark ? 0.18 : 0.1),
              color: primaryMain,
              '& .MuiListItemIcon-root': {
                color: primaryMain,
              },
              '&:hover': {
                backgroundColor: alpha(primaryMain, isDark ? 0.24 : 0.15),
              },
            },
          },
        },
      },
      MuiDialog: {
        styleOverrides: {
          paper: {
            borderRadius: 18,
            border: `1px solid ${divider}`,
          },
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: 10,
          },
        },
      },
    },
  });
}
