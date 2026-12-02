import { Box, Card, CardContent } from '@mui/material';
import { Container } from '@mui/system';

const Register = () => {
  return (
    <Container maxWidth="xl">
      <Box
        sx={{
          width: '100%',
          border: 1,
          borderRadius: '5px',
          borderWidth: 4,
          borderColor: '#F1F3F4',
          backgroundColor: '#E7EBEF'
        }}
      >
        <Card>
          <CardContent>
            <h2>Register New Client</h2>
          </CardContent>
        </Card>
      </Box>
    </Container>
  );
};

export default Register;
