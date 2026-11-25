import axios from 'axios';
import { useEffect, useState } from 'react';
import {
  Box,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip
} from '@mui/material';
import IconButton from '@mui/material/IconButton';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import AddIcon from '@mui/icons-material/Add';
import { Refresh } from '@mui/icons-material';
import { Container } from '@mui/system';

export type PharmacyRoute = {
  _id?: string;
  id: string;
  name?: string;
  scriptUrl: string;
};

const emptyRoute: PharmacyRoute = {
  id: '',
  name: '',
  scriptUrl: ''
};

const PharmacyRoutes = () => {
  const [routes, setRoutes] = useState<PharmacyRoute[]>([]);
  const [selectedRoute, setSelectedRoute] = useState<PharmacyRoute>(emptyRoute);
  const [isLoading, setIsLoading] = useState(true);
  const [openEdit, setOpenEdit] = useState(false);

  const getPharmacyRoutes = async () => {
    setIsLoading(true);
    try {
      const response = await axios.get<PharmacyRoute[]>(
        `${process.env.BACKEND_API_BASE}/api/pharmacy-routes`
      );
      setRoutes(response.data);
    } catch (error) {
      console.log('Error fetching pharmacy routes -- > ', error);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    getPharmacyRoutes();
  }, []);

  const editRoute = (route: PharmacyRoute) => {
    setSelectedRoute(route);
    setOpenEdit(true);
  };

  const addRoute = () => {
    setSelectedRoute(emptyRoute);
    setOpenEdit(true);
  };

  const deleteRoute = async (route: PharmacyRoute) => {
    if (!route._id) {
      return;
    }

    try {
      await axios.delete(`${process.env.BACKEND_API_BASE}/api/pharmacy-routes/${route._id}`);
      await getPharmacyRoutes();
    } catch (error) {
      console.log('Error deleting pharmacy route -- > ', error);
    }
  };

  const closeEdit = () => {
    setOpenEdit(false);
    setSelectedRoute(emptyRoute);
  };

  const saveRoute = async () => {
    const payload = {
      id: selectedRoute.id.trim(),
      name: selectedRoute.name?.trim() || selectedRoute.id.trim(),
      scriptUrl: selectedRoute.scriptUrl.trim()
    };

    try {
      if (selectedRoute._id) {
        await axios.put(`${process.env.BACKEND_API_BASE}/api/pharmacy-routes/${selectedRoute._id}`, payload);
      } else {
        await axios.post(`${process.env.BACKEND_API_BASE}/api/pharmacy-routes`, payload);
      }
      closeEdit();
      await getPharmacyRoutes();
    } catch (error) {
      console.log('Error saving pharmacy route -- > ', error);
    }
  };

  const fieldsFilled = Boolean(selectedRoute.id.trim() && selectedRoute.scriptUrl.trim());

  return (
    <Container maxWidth="xl" sx={{ marginTop: 2 }}>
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
          <div className="right-btn">
            <Button
              variant="contained"
              sx={{ backgroundColor: '#53508E' }}
              startIcon={<AddIcon />}
              onClick={addRoute}
            >
              Add
            </Button>
            <Button
              variant="contained"
              sx={{ backgroundColor: '#53508E' }}
              startIcon={<Refresh />}
              onClick={getPharmacyRoutes}
            >
              Refresh
            </Button>
          </div>
          <CardContent>
            <h2 className="title">Pharmacy NCPDP Routing</h2>
            {routes.length < 1 && !isLoading ? (
              <h3>No pharmacy routes configured</h3>
            ) : (
              <TableContainer component={Paper}>
                <Table sx={{ minWidth: 650 }} aria-label="pharmacy routing table">
                  <TableHead sx={{ fontWeight: 'bold' }}>
                    <TableRow sx={{ fontWeight: 'bold' }}>
                      <TableCell align="left">Header.To ID</TableCell>
                      <TableCell align="left">Name</TableCell>
                      <TableCell align="left">NCPDP Script Endpoint</TableCell>
                      <TableCell align="left">Actions</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {routes.map(route => (
                      <TableRow key={route._id || route.id}>
                        <TableCell align="left" className="btn-group">
                          {route.id}
                        </TableCell>
                        <TableCell align="left" className="btn-group">
                          {route.name}
                        </TableCell>
                        <TableCell align="left" className="btn-group">
                          {route.scriptUrl}
                        </TableCell>
                        <TableCell align="left" className="btn-group">
                          <Tooltip title="Edit Pharmacy Route" placement="top">
                            <IconButton aria-label="edit" onClick={() => editRoute(route)}>
                              <EditIcon />
                            </IconButton>
                          </Tooltip>
                          <Tooltip title="Delete Pharmacy Route" placement="top">
                            <IconButton aria-label="delete" onClick={() => deleteRoute(route)}>
                              <DeleteIcon />
                            </IconButton>
                          </Tooltip>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </CardContent>
        </Card>
      </Box>
      <Dialog open={openEdit} onClose={closeEdit} fullWidth maxWidth="md">
        <DialogTitle className="popup-title">
          {selectedRoute._id ? 'Edit Pharmacy Route' : 'Add Pharmacy Route'}
        </DialogTitle>
        <DialogContent style={{ paddingTop: '15px', borderBottom: '1px solid #F1F3F4' }}>
          <div className="section">
            <DialogContentText style={{ width: '160px' }}>Header.To ID:</DialogContentText>
            <TextField
              fullWidth
              margin="dense"
              value={selectedRoute.id}
              onChange={event => setSelectedRoute(prevState => ({ ...prevState, id: event.target.value }))}
              variant="standard"
            />
          </div>
          <div className="section">
            <DialogContentText style={{ width: '160px' }}>Name:</DialogContentText>
            <TextField
              fullWidth
              margin="dense"
              value={selectedRoute.name}
              onChange={event => setSelectedRoute(prevState => ({ ...prevState, name: event.target.value }))}
              variant="standard"
            />
          </div>
          <div className="section">
            <DialogContentText style={{ width: '220px' }}>NCPDP Script Endpoint:</DialogContentText>
            <TextField
              fullWidth
              margin="dense"
              value={selectedRoute.scriptUrl}
              onChange={event => setSelectedRoute(prevState => ({ ...prevState, scriptUrl: event.target.value }))}
              variant="standard"
            />
          </div>
        </DialogContent>
        <DialogActions>
          <Button onClick={closeEdit} variant="outlined" sx={{ borderColor: '#53508E', color: '#53508E' }}>
            Cancel
          </Button>
          <Button
            onClick={saveRoute}
            variant="outlined"
            sx={{ borderColor: '#53508E', color: '#53508E' }}
            disabled={!fieldsFilled}
          >
            Save
          </Button>
        </DialogActions>
      </Dialog>
    </Container>
  );
};

export default PharmacyRoutes;
